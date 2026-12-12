"use strict";

const { dateKey, isDate, formatDate, matchesFilter, validateFile } = Portal;
let scholarId = null;
let assignedWork = [];
let lastSnapshot = null;
let refresh;

const search = document.querySelector("#catalog-search");
const catalogList = document.querySelector("#catalog");
const catalogFeedback = document.querySelector("#catalog-feedback");
const historyRows = document.querySelector("#loan-history-rows");
const cardTemplate = document.querySelector("#catalog-card-template");
const viewTemplate = document.querySelector("#item-view-template");
const catalogEntries = new Map();

const loanLabels = {
    pending: ["Pending approval", "pending"],
    approved: ["Approved · Reserved", "neutral"],
    issued: ["Issued", "success"],
    rejected: ["Rejected", "rejected"],
    returned: ["Returned", "success"]
};
const activeStatuses = new Set(["pending", "approved", "issued"]);

function activeRequest(itemId, requests) {
    return requests.find((request) => request.equipment_id === itemId && activeStatuses.has(request.status));
}

function filterCatalog() {
    let matchCount = 0;
    for (const { card, name } of catalogEntries.values()) {
        const matches = matchesFilter(name, "", { term: search.value });
        card.hidden = !matches;
        if (matches) matchCount += 1;
    }
    catalogFeedback.textContent = matchCount ? "" : catalogEntries.size
        ? "No items found. Try another instrument or book name."
        : "No items are currently listed in the lab catalog.";
}

function showFeedback(element, message, isError = false) {
    element.textContent = message;
    element.dataset.error = String(isError);
}

function showStatus(element, text, tone) {
    element.className = "status status-" + tone;
    element.textContent = text;
}

function appendHistoryDate(cell, value) {
    if (!value) {
        cell.textContent = "—";
        return;
    }
    const time = document.createElement("time");
    time.dateTime = value;
    time.textContent = formatDate(value);
    cell.append(time);
}

function renderRequests(requests) {
    const rows = document.createDocumentFragment();
    for (const request of requests) {
        const row = document.createElement("tr");
        const itemName = document.createElement("th");
        itemName.scope = "row";
        itemName.textContent = request.equipment_name;
        row.append(itemName);
        const badge = document.createElement("span");
        showStatus(badge, ...loanLabels[request.status]);
        row.insertCell().append(badge);
        appendHistoryDate(row.insertCell(), request.issued_at);
        appendHistoryDate(row.insertCell(), request.expected_return_on);
        appendHistoryDate(row.insertCell(), request.returned_at);
        rows.append(row);
    }
    if (!requests.length) {
        const row = document.createElement("tr");
        const cell = row.insertCell();
        cell.colSpan = 5;
        cell.textContent = "You have no lending requests yet.";
        rows.append(row);
    }
    historyRows.replaceChildren(rows);
    const issued = requests.filter((request) => request.status === "issued");
    const card = document.querySelector('.stat-card[href="#lending-history"]');
    card.querySelector("strong").textContent = issued.length;
    const next = issued.map((request) => request.expected_return_on).sort()[0];
    card.querySelector("small").textContent = next ? "Next return " + formatDate(next) : "No items currently issued";
}

async function submitRequest(itemId, form, historyLink) {
    const owner = scholarId;
    const button = form.querySelector("button");
    const dateInput = form.elements.expectedReturn;
    const feedback = form.querySelector(".feedback");
    if (button.disabled || !owner) return;
    dateInput.min = dateKey();
    let date;
    try {
        date = Portal.validateDate(dateInput.value, dateInput.min, "expected return date");
    } catch (error) {
        dateInput.setAttribute("aria-invalid", "true");
        showFeedback(feedback, error.message, true);
        dateInput.focus();
        return;
    }
    form.dataset.busy = "true";
    button.disabled = true;
    dateInput.disabled = true;
    showFeedback(feedback, "Sending request…");
    try {
        await Portal.rpc("request_loan", { p_equipment_id: itemId, p_expected_return_on: date });
        if (scholarId !== owner) return;
        form.dataset.canRequest = "false";
        showFeedback(feedback, "Request sent. Faculty approval is required.");
        await refresh();
        if (!historyLink.hidden) historyLink.focus();
    } catch (error) {
        if (scholarId === owner) showFeedback(feedback, error.message, true);
    } finally {
        delete form.dataset.busy;
        button.disabled = form.dataset.canRequest !== "true";
        dateInput.disabled = button.disabled;
    }
}

function createCatalogEntry(itemId) {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const detail = viewTemplate.content.firstElementChild.cloneNode(true);
    const detailId = "catalog-item-" + itemId;
    detail.id = detailId;
    detail.querySelector("h1").id = detailId + "-title";
    detail.setAttribute("aria-labelledby", detailId + "-title");
    card.querySelector(".catalog-link").href = "#" + detailId;

    const form = detail.querySelector("form");
    const dateInput = form.elements.expectedReturn;
    const feedback = form.querySelector(".feedback");
    const historyLink = detail.querySelector(".history-link");
    dateInput.id = detailId + "-return";
    feedback.id = detailId + "-feedback";
    form.querySelector("label").htmlFor = dateInput.id;
    dateInput.setAttribute("aria-describedby", feedback.id);
    dateInput.min = dateKey();

    dateInput.addEventListener("focus", () => { dateInput.min = dateKey(); });
    dateInput.addEventListener("input", () => {
        dateInput.removeAttribute("aria-invalid");
        showFeedback(feedback, "");
    });
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        submitRequest(itemId, form, historyLink);
    });

    document.body.append(detail);
    return { card, detail, form, dateInput, feedback, historyLink };
}

function updateCatalogEntry(entry, item, requests) {
    const { card, detail, form, dateInput, feedback, historyLink } = entry;
    entry.name = item.name;
    const availability = item.availability;
    const own = activeRequest(item.id, requests);
    const canRequest = !own && availability === "Available";

    card.querySelector("h3").textContent = item.name;
    card.querySelector(".item-description").textContent = item.description;
    card.querySelector(".item-condition").textContent = Portal.conditionLabel(item.condition);
    showStatus(card.querySelector(".status"), availability, availability === "Available" ? "success"
        : availability === "Issued" ? "pending" : "neutral");
    card.querySelector(".catalog-link").textContent = canRequest ? "View details and request" : "View details";

    detail.querySelector("h1").textContent = item.name;
    detail.querySelector(".item-description").textContent = item.description;
    detail.querySelector(".inventory-id").textContent = item.asset_code;
    detail.querySelector(".item-view-status").textContent = availability + " · Condition: " + Portal.conditionLabel(item.condition);
    const availabilityNote = detail.querySelector(".availability-note");
    const availableDate = item.availableDate;
    availabilityNote.hidden = availability === "Available";
    availabilityNote.querySelector("strong").textContent = isDate(availableDate)
        ? formatDate(availableDate) : "Date to be confirmed";

    form.hidden = !canRequest && !own;
    form.dataset.canRequest = String(canRequest);
    dateInput.disabled = !canRequest || Object.hasOwn(form.dataset, "busy");
    const button = form.querySelector('button[type="submit"]');
    button.disabled = dateInput.disabled;
    button.textContent = own ? (loanLabels[own.status] || loanLabels.pending)[0] : "Request issue";
    historyLink.hidden = !requests.some((request) => request.equipment_id === item.id);
    if (own && feedback.dataset.error !== "true") showFeedback(feedback, "See this request in your lending history.");
}

function renderLending(items, requests) {

    const listedIds = new Set(items.map((item) => item.id));
    for (const [id, entry] of catalogEntries) {
        if (listedIds.has(id)) continue;
        if (location.hash === "#" + entry.detail.id) location.replace("#catalog");
        entry.card.remove();
        entry.detail.remove();
        catalogEntries.delete(id);
    }

    let nextCard = catalogList.firstElementChild;
    for (const item of items) {
        let entry = catalogEntries.get(item.id);
        if (!entry) {
            entry = createCatalogEntry(item.id);
            catalogEntries.set(item.id, entry);
        }
        updateCatalogEntry(entry, item, requests);
        if (entry.card === nextCard) nextCard = nextCard.nextElementSibling;
        else catalogList.insertBefore(entry.card, nextCard);
    }

    filterCatalog();
    renderRequests(requests);
}

search.disabled = false;
search.addEventListener("input", filterCatalog);
document.querySelector("#catalog-browse").addEventListener("click", () => {
    search.value = "";
    filterCatalog();
});

function renderStudentAttendance(attendance) {
    const present = attendance.filter((entry) => entry.present).length;
    const absent = attendance.length - present;

    const total = present + absent;
    const percentage = total ? Math.round(present * 100 / total) : 0;
    const displayPercentage = total ? percentage + "%" : "—";
    const daysLabel = (days) => days + (days === 1 ? " day" : " days");
    const progress = document.querySelector("#attendance-progress");

    document.querySelector("#attendance-overview-percent").textContent = displayPercentage;
    document.querySelector("#attendance-overview-summary").textContent = total
        ? present + " of " + total + " recorded " + (total === 1 ? "day" : "days") + " present"
        : "No attendance recorded";
    document.querySelector("#attendance-percent").textContent = displayPercentage;
    document.querySelector("#attendance-present-days").textContent = daysLabel(present);
    document.querySelector("#attendance-absent-days").textContent = daysLabel(absent);
    progress.value = percentage;
    progress.textContent = displayPercentage;
    progress.hidden = !total;
}

const assignmentRows = document.querySelector("#student-assignment-rows");
const assignmentFeedback = document.querySelector("#assignment-file-feedback");
const submissionDialog = document.querySelector("#student-assignment-dialog");
const submissionForm = document.querySelector("#student-assignment-form");
const submissionFile = document.querySelector("#assignment-file");
const submissionError = document.querySelector("#student-assignment-error");
const submitAssignmentButton = document.querySelector("#student-assignment-submit");
const cancelSubmission = document.querySelector("#student-assignment-cancel");
const submissionPreview = document.querySelector("#assignment-file-preview");
const previewName = document.querySelector("#assignment-preview-name");
const previewSize = document.querySelector("#assignment-preview-size");
const previewOpen = document.querySelector("#assignment-preview-open");
const previewMessage = document.querySelector("#assignment-preview-message");
const previewPdf = createPdfPreview(document.querySelector("#assignment-pdf-preview"));
const previewOffice = document.querySelector("#assignment-office-preview");
let studentSubmissions = new Map();
let selectedAssignment = null;
let submittingAssignment = false;
let previewUrl = "";
let previewRequest = 0;
let previewedFile = null;

let selectedRevision = null;
let stagedSubmission = null;

function assignedToScholar() {
    return assignedWork;
}

function assignmentElement(tag, text = "", className = "") {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
}

function assignmentButton(label, handler) {
    const button = assignmentElement("button", label, "button-outline");
    button.type = "button";
    button.addEventListener("click", handler);
    return button;
}

function clearAssignmentPreview() {
    previewRequest += 1;
    previewedFile = null;
    stagedSubmission = null;
    submitAssignmentButton.disabled = true;
    submissionPreview.hidden = true;
    previewPdf.clear();
    previewOffice.hidden = true;
    previewOffice.replaceChildren();
    previewOpen.removeAttribute("href");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = "";
}

function fileSizeLabel(bytes) {
    if (bytes < 1024) return bytes + (bytes === 1 ? " byte" : " bytes");
    const inMegabytes = bytes >= 1024 * 1024;
    const size = bytes / (inMegabytes ? 1024 * 1024 : 1024);
    return size.toLocaleString("en-IN", { maximumFractionDigits: 1 }) + (inMegabytes ? " MB" : " KB");
}

async function previewAssignmentFile() {
    clearAssignmentPreview();
    showFeedback(submissionError, "");
    const file = submissionFile.files[0];
    if (!file) return;
    try {
        validateFile(file);
    } catch (error) {
        showFeedback(submissionError, error.message, true);
        return;
    }

    const selection = previewRequest;
    const extension = file.name.split(".").at(-1).toLowerCase();
    const isPdf = extension === "pdf";
    previewUrl = URL.createObjectURL(isPdf ? new Blob([file], { type: "application/pdf" }) : file);
    previewName.textContent = file.name;
    previewSize.textContent = fileSizeLabel(file.size);
    previewOpen.href = previewUrl;
    previewOpen.textContent = isPdf ? "Open PDF in new tab" : "Download original";
    if (isPdf) {
        previewOpen.removeAttribute("download");
        previewOpen.target = "_blank";
        previewOpen.rel = "noopener";
    } else {
        previewOpen.removeAttribute("target");
        previewOpen.download = file.name;
    }
    submissionPreview.hidden = false;

    if (isPdf) {
        previewMessage.textContent = "Preparing a PDF preview…";
        try {
            await previewPdf.open(file);
            if (selection !== previewRequest) return;
            previewMessage.textContent = "Review the pages below before submitting.";
        } catch {
            if (selection !== previewRequest) return;
            previewPdf.clear();
            previewMessage.textContent = "This PDF could not be previewed here. Open it in a new tab to review it.";
        }
    } else if (extension === "docx" || extension === "pptx") {
        previewMessage.textContent = "Preparing a text preview…";
        try {
            const { sections, truncated } = await readOfficePreview(file, extension);
            if (selection !== previewRequest) return;
            if (sections.some((section) => section.lines.length)) {
                for (const { title, lines } of sections) {
                    const section = assignmentElement("section");
                    if (title) section.append(assignmentElement("h3", title));
                    for (const line of lines) section.append(assignmentElement("p", line));
                    if (!lines.length) section.append(assignmentElement("p", "No text on this slide."));
                    previewOffice.append(section);
                }
                previewOffice.hidden = false;
                previewMessage.textContent = truncated
                    ? "Partial text preview. Download the original to see the full document and its formatting."
                    : "Text preview. Download the original to see its images and formatting.";
            } else {
                previewMessage.textContent = "No text was available to preview. Download the original to review it.";
            }
        } catch {
            if (selection !== previewRequest) return;
            previewMessage.textContent = "Text preview is unavailable for this file. Download the original to review it.";
        }
    } else {
        previewMessage.textContent = "Download the original to review it in Word or PowerPoint before submitting.";
    }

    previewedFile = file;
    submitAssignmentButton.disabled = false;
}

function openAssignmentDialog(assignment, currentSubmission) {
    selectedAssignment = assignment.id;
    selectedRevision = currentSubmission?.revision ?? null;
    submissionForm.reset();
    clearAssignmentPreview();
    showFeedback(submissionError, "");
    document.querySelector("#student-assignment-title").textContent = currentSubmission ? "Replace submission" : "Submit assignment";
    document.querySelector("#student-assignment-name").textContent = assignment.title;
    document.querySelector("#assignment-formats").textContent = currentSubmission
        ? "Choose a PDF, Word, or PowerPoint file. Replacing the file resets its review status."
        : "Accepted formats include PDF, Word, and PowerPoint.";
    submitAssignmentButton.textContent = currentSubmission ? "Submit replacement" : "Submit assignment";
    submissionDialog.showModal();
}

function renderStudentAssignments() {
    const assignments = assignedToScholar();
    const rows = document.createDocumentFragment();
    const outstanding = [];
    for (const assignment of assignments) {
        const submission = studentSubmissions.get(assignment.id);
        if (!submission) outstanding.push(assignment);

        const row = document.createElement("tr");
        const title = assignmentElement("th", assignment.title);
        title.scope = "row";
        if (assignment.instructions) title.append(assignmentElement("small", assignment.instructions, "assignment-note"));
        row.append(title);
        appendHistoryDate(row.insertCell(), assignment.due_on);

        const submitted = row.insertCell();
        const submissionStatus = assignmentElement("span");
        showStatus(submissionStatus, submission ? "Submitted" : "Not submitted", submission ? "success" : "pending");
        submitted.append(submissionStatus);

        const review = row.insertCell();
        if (submission) {
            const badge = assignmentElement("span");
            showStatus(badge, submission.checked_at ? "Checked" : "Awaiting review", submission.checked_at ? "success" : "neutral");
            review.append(badge);
        } else {
            review.textContent = "Awaiting submission";
        }

        const actions = assignmentElement("div", "", "assignment-actions");
        actions.append(assignmentButton(submission ? "Replace submission" : "Submit file", () => openAssignmentDialog(assignment, submission)));
        if (submission) {
            actions.append(assignmentButton("Download", async () => {
                const owner = scholarId;
                try {
                    const blob = await Portal.fetchFile("submission", submission.object_path);
                    if (scholarId === owner) Portal.saveBlob(blob, submission.original_name);
                } catch (error) {
                    if (scholarId === owner) showFeedback(assignmentFeedback, error.message, true);
                }
            }));
        }
        row.insertCell().append(actions);
        rows.append(row);
    }

    if (!assignments.length) {
        const row = document.createElement("tr");
        const cell = row.insertCell();
        cell.colSpan = 5;
        cell.textContent = "You have no assigned work yet.";
        rows.append(row);
    }
    assignmentRows.replaceChildren(rows);

    document.querySelector("#assignment-due-count").textContent = outstanding.length;
    const nextDue = outstanding.map((assignment) => assignment.due_on).filter((due) => isDate(due) && due >= dateKey()).sort()[0];
    document.querySelector("#assignment-next-due").textContent = nextDue
        ? "Next due " + formatDate(nextDue)
        : outstanding.length ? "Outstanding work is overdue" : "No work awaiting submission";
}

cancelSubmission.addEventListener("click", () => submissionDialog.close());
submissionDialog.addEventListener("cancel", (event) => {
    if (submittingAssignment) event.preventDefault();
});
submissionDialog.addEventListener("close", () => {
    if (!submissionDialog.open) clearAssignmentPreview();
});
submissionFile.addEventListener("change", previewAssignmentFile);
submissionForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submittingAssignment || !previewedFile) return;
    const assignment = assignedToScholar().find((entry) => entry.id === selectedAssignment);
    if (!assignment) {
        showFeedback(submissionError, "This assignment is no longer assigned to you.", true);
        return;
    }

    const owner = scholarId;
    if (!owner) return;
    submittingAssignment = true;
    submitAssignmentButton.disabled = true;
    cancelSubmission.disabled = true;
    submissionFile.disabled = true;
    try {
        showFeedback(submissionError, "Uploading and submitting…");
        stagedSubmission ??= Portal.stageFile("submission", owner + "/" + assignment.id, previewedFile);
        const staged = stagedSubmission;
        const file = previewedFile;
        await staged.upload();
        if (scholarId !== owner) return;
        await Portal.rpc("submit_assignment", {
            p_assignment_id: assignment.id, p_object_path: staged.path,
            p_original_name: file.name, p_expected_revision: selectedRevision
        });
        if (scholarId !== owner) return;
    } catch (error) {
        if (scholarId === owner) {
            showFeedback(submissionError, error.message, true);
            if (error.code === "40001") void refresh();
        }
        return;
    } finally {
        submittingAssignment = false;
        submitAssignmentButton.disabled = !previewedFile;
        cancelSubmission.disabled = false;
        submissionFile.disabled = false;
    }

    submissionDialog.close();
    showFeedback(assignmentFeedback, "File submitted. Faculty can now review it.");
    await refresh();
});

refresh = Portal.start("scholar", async (identity, current) => {
    const own = (query) => query.eq("scholar_id", identity.profile_id);
    const [attendance, recipients, submissions, items, loans, materials] = await Promise.all([
        Portal.rows("attendance", "attendance_date,present", ["attendance_date"],
            (query) => own(query).lte("attendance_date", dateKey())),
        Portal.rows("assignment_recipients", "assignment_id,agrm_assignments(id,title,instructions,due_on)", ["assignment_id"], own),
        Portal.rows("assignment_submissions", "assignment_id,revision,object_path,original_name,checked_at", ["assignment_id"], own),
        Portal.catalog(),
        Portal.rows("loans", "id,equipment_id,equipment_name,status,expected_return_on,issued_at,returned_at,requested_at",
            ["requested_at", "id"], own),
        Portal.materials()
    ]);
    if (!current()) return;
    const snapshot = JSON.stringify([dateKey(), identity, attendance, recipients, submissions, items, loans, materials]);
    if (snapshot === lastSnapshot) return;
    scholarId = identity.profile_id;
    Portal.get("scholar-name").textContent = identity.display_name;
    Portal.get("scholar-caption").hidden = false;
    assignedWork = recipients.map((recipient) => recipient.agrm_assignments).filter(Boolean)
        .sort((first, second) => first.due_on.localeCompare(second.due_on));
    studentSubmissions = new Map(submissions.map((submission) => [submission.assignment_id, submission]));
    renderStudentAttendance(attendance);
    renderStudentAssignments();
    renderLending(items, loans.reverse());
    PortalMaterials.render(materials, "No shared materials have been published.");
    lastSnapshot = snapshot;
}, () => {
    scholarId = null;
    lastSnapshot = null;
    assignedWork = [];
    studentSubmissions.clear();
    Portal.get("scholar-name").textContent = "";
    Portal.get("scholar-caption").hidden = true;
    submissionDialog.close();
    submissionForm.reset();
    clearAssignmentPreview();
    PortalMaterials.clear();
    for (const { card, detail } of catalogEntries.values()) {
        card.remove();
        detail.remove();
    }
    catalogEntries.clear();
    renderRequests([]);
    renderStudentAssignments();
    renderStudentAttendance([]);
    showFeedback(assignmentFeedback, "");
});
