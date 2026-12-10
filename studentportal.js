"use strict";

const { activeLoan, inventoryStatus, dateKey, isDate, matchesFilter, seed,
    submissionId, listSubmissions, saveSubmission, downloadSubmission, watchSubmissions, validateFile } = FacultyPortalData;
const requestStoreKey = "agrm-student-portal-preview-requests-v1";
const facultyStoreKey = "agrm-faculty-portal-v1";
const search = document.querySelector("#catalog-search");
const catalogList = document.querySelector("#catalog");
const catalogFeedback = document.querySelector("#catalog-feedback");
const historyRows = document.querySelector("#loan-history-rows");
const cardTemplate = document.querySelector("#catalog-card-template");
const viewTemplate = document.querySelector("#item-view-template");
const catalogEntries = new Map();
const dateFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
const detailLinks = new Map([
    ["AGRM-INS-014", "multimeter-details"],
    ["AGRM-BK-008", "machinery-book-details"],
    ["AGRM-INS-027", "soil-probe-details"]
]);
const loanLabels = {
    pending: ["Pending approval", "pending"],
    approved: ["Approved · Reserved", "neutral"],
    issued: ["Issued", "success"],
    rejected: ["Rejected", "rejected"],
    returned: ["Returned", "success"]
};
const activeStatuses = new Set(["pending", "approved", "issued"]);

function readStorage(key) {
    try {
        return JSON.parse(localStorage.getItem(key));
    } catch {
        return null;
    }
}

function readRequests() {
    const stored = readStorage(requestStoreKey);
    return Array.isArray(stored) ? stored.filter((request) =>
        request && typeof request.itemId === "string" && isDate(request.expectedReturn)) : [];
}

function readFacultyState() {
    const stored = readStorage(facultyStoreKey);
    return Array.isArray(stored?.items) && Array.isArray(stored?.loans) ? stored : seed();
}

function requestStatus(request, faculty) {
    const id = request.id || "student:" + request.itemId;
    return faculty.loans.find((loan) => loan.id === id) || request;
}

function activeRequest(itemId, requests, faculty) {
    return requests.find((request) => request.itemId === itemId
        && activeStatuses.has(requestStatus(request, faculty).status || "pending"));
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

function formatDate(value) {
    return dateFormat.format(new Date(value + "T00:00:00"));
}

function appendHistoryDate(cell, value) {
    if (!isDate(value)) {
        cell.textContent = "—";
        return;
    }
    const time = document.createElement("time");
    time.dateTime = value;
    time.textContent = formatDate(value);
    cell.append(time);
}

function renderRequests(requests, faculty) {
    for (const row of historyRows.querySelectorAll("[data-preview-request]")) row.remove();

    const rows = document.createDocumentFragment();
    const inventory = new Map(faculty.items.map((item) => [item.id, item]));
    for (const request of [...requests].reverse()) {
        const resolution = requestStatus(request, faculty);
        const row = document.createElement("tr");
        row.dataset.previewRequest = "";

        const itemName = document.createElement("th");
        itemName.scope = "row";
        itemName.textContent = resolution.itemName || inventory.get(request.itemId)?.name || request.itemId;
        row.append(itemName);

        const status = document.createElement("span");
        showStatus(status, ...(loanLabels[resolution.status] || loanLabels.pending));
        row.insertCell().append(status);
        appendHistoryDate(row.insertCell(), resolution.issued);
        appendHistoryDate(row.insertCell(), resolution.expectedReturn);
        rows.append(row);
    }
    historyRows.prepend(rows);
}

function submitRequest(itemId, form, historyLink) {
    const requests = readRequests();
    const faculty = readFacultyState();
    const item = faculty.items.find((entry) => entry.id === itemId);
    const dateInput = form.elements.expectedReturn;
    const feedback = form.querySelector(".feedback");

    if (activeRequest(itemId, requests, faculty)) {
        refreshLending();
        return;
    }
    if (!item || inventoryStatus(faculty, item) !== "Available") {
        showFeedback(feedback, "This item is unavailable for borrowing.", true);
        return;
    }

    const value = dateInput.value;
    dateInput.min = dateKey();
    if (!isDate(value) || value < dateInput.min) {
        dateInput.setAttribute("aria-invalid", "true");
        showFeedback(feedback, isDate(value) ? "Expected return date must be today or later."
            : "Enter a valid expected return date.", true);
        dateInput.focus();
        return;
    }

    requests.push({ id: "preview-" + crypto.randomUUID(), itemId, itemName: item.name, expectedReturn: value });
    try {
        localStorage.setItem(requestStoreKey, JSON.stringify(requests));
    } catch {
        showFeedback(feedback, "The request could not be saved in this browser.", true);
        return;
    }

    dateInput.removeAttribute("aria-invalid");
    refreshLending();
    historyLink.focus();
}

function createCatalogEntry(itemId) {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const detail = viewTemplate.content.firstElementChild.cloneNode(true);
    const detailId = detailLinks.get(itemId) ||
        "catalog-item-" + Array.from(itemId, (part) => part.codePointAt(0).toString(16)).join("-");
    detail.id = detailId;
    detail.querySelector("h1").id = detailId + "-title";
    detail.setAttribute("aria-labelledby", detailId + "-title");
    card.querySelector(".catalog-link").href = "#" + detailId;

    const form = detail.querySelector("form");
    const dateInput = form.elements.expectedReturn;
    const feedback = form.querySelector(".feedback");
    const historyLink = detail.querySelector(".history-link");
    dateInput.id = detailId === "multimeter-details" ? "return-date" : detailId + "-return";
    feedback.id = detailId === "multimeter-details" ? "request-feedback" : detailId + "-feedback";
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

function updateCatalogEntry(entry, item, faculty, requests) {
    const { card, detail, form, dateInput, feedback, historyLink } = entry;
    entry.name = item.name;
    const availability = inventoryStatus(faculty, item);
    const own = activeRequest(item.id, requests, faculty);
    const canRequest = !own && availability === "Available";

    card.querySelector("h3").textContent = item.name;
    card.querySelector(".item-description").textContent = item.description;
    card.querySelector(".item-condition").textContent = item.condition;
    showStatus(card.querySelector(".status"), availability, availability === "Available" ? "success"
        : availability === "Issued" ? "pending" : "neutral");
    card.querySelector(".catalog-link").textContent = canRequest ? "View details and request" : "View details";

    detail.querySelector("h1").textContent = item.name;
    detail.querySelector(".item-description").textContent = item.description;
    detail.querySelector(".inventory-id").textContent = item.id;
    detail.querySelector(".item-view-status").textContent = availability + " · Condition: " + item.condition;
    const availabilityNote = detail.querySelector(".availability-note");
    const availableDate = activeLoan(faculty, item.id)?.expectedReturn || item.availableDate;
    availabilityNote.hidden = availability === "Available";
    availabilityNote.querySelector("strong").textContent = isDate(availableDate)
        ? formatDate(availableDate) : "Date to be confirmed";

    form.hidden = !canRequest && !own;
    dateInput.disabled = !canRequest;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = !canRequest;
    button.textContent = own ? (loanLabels[requestStatus(own, faculty).status] || loanLabels.pending)[0] : "Request issue";
    historyLink.hidden = !requests.some((request) => request.itemId === item.id);
    showFeedback(feedback, own ? "See this request in your lending history." : "");
}

function refreshLending() {
    const faculty = readFacultyState();
    const requests = readRequests();
    const items = faculty.items.filter((item) => !item.archived);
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
        updateCatalogEntry(entry, item, faculty, requests);
        if (entry.card === nextCard) nextCard = nextCard.nextElementSibling;
        else catalogList.insertBefore(entry.card, nextCard);
    }

    filterCatalog();
    renderRequests(requests, faculty);
}

search.disabled = false;
search.addEventListener("input", filterCatalog);
document.querySelector("#catalog-browse").addEventListener("click", () => {
    search.value = "";
    filterCatalog();
});
window.addEventListener("storage", (event) => {
    if (event.key === null || [requestStoreKey, facultyStoreKey].includes(event.key)) refreshLending();
});
window.addEventListener("pageshow", refreshLending);
refreshLending();

const scholarId = document.querySelector("#scholar-name").dataset.scholarId;

function renderStudentAttendance() {
    const { attendance = {} } = readFacultyState();
    const today = dateKey();
    let present = 0;
    let absent = 0;

    for (const [date, record] of Object.entries(attendance || {})) {
        if (!isDate(date) || date > today) continue;
        if (record?.[scholarId] === true) present += 1;
        if (record?.[scholarId] === false) absent += 1;
    }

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

const notifySubmissionChange = watchSubmissions(refreshStudentSubmissions);

function assignedToScholar() {
    return (readFacultyState().assignments || []).filter((assignment) => assignment.recipients.includes(scholarId));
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
        const submission = studentSubmissions.get(submissionId(assignment.id, scholarId));
        if (!submission) outstanding.push(assignment);

        const row = document.createElement("tr");
        const title = assignmentElement("th", assignment.title);
        title.scope = "row";
        if (assignment.instructions) title.append(assignmentElement("small", assignment.instructions, "assignment-note"));
        row.append(title);
        appendHistoryDate(row.insertCell(), assignment.due);

        const submitted = row.insertCell();
        const submissionStatus = assignmentElement("span");
        showStatus(submissionStatus, submission ? "Submitted" : "Not submitted", submission ? "success" : "pending");
        submitted.append(submissionStatus);

        const review = row.insertCell();
        if (submission) {
            const badge = assignmentElement("span");
            showStatus(badge, submission.checked ? "Checked" : "Awaiting review", submission.checked ? "success" : "neutral");
            review.append(badge);
        } else {
            review.textContent = "Awaiting submission";
        }

        const actions = assignmentElement("div", "", "assignment-actions");
        actions.append(assignmentButton(submission ? "Replace submission" : "Submit file", () => openAssignmentDialog(assignment, submission)));
        if (submission) {
            actions.append(assignmentButton("Download", async () => {
                try {
                    await downloadSubmission(submission.id, submission.revision);
                } catch (error) {
                    showFeedback(assignmentFeedback, error.message, true);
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
    const nextDue = outstanding.map((assignment) => assignment.due).filter((due) => isDate(due) && due >= dateKey()).sort()[0];
    document.querySelector("#assignment-next-due").textContent = nextDue
        ? "Next due " + formatDate(nextDue)
        : outstanding.length ? "Outstanding work is overdue" : "No work awaiting submission";
}

async function refreshStudentSubmissions() {
    try {
        studentSubmissions = new Map((await listSubmissions())
            .filter((submission) => submission.scholarId === scholarId)
            .map((submission) => [submission.id, submission]));
    } catch (error) {
        showFeedback(assignmentFeedback, error.message, true);
    }
    renderStudentAssignments();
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

    submittingAssignment = true;
    submitAssignmentButton.disabled = true;
    cancelSubmission.disabled = true;
    submissionFile.disabled = true;
    try {
        await saveSubmission(assignment.id, scholarId, previewedFile);
    } catch (error) {
        showFeedback(submissionError, error.message, true);
        return;
    } finally {
        submittingAssignment = false;
        submitAssignmentButton.disabled = !previewedFile;
        cancelSubmission.disabled = false;
        submissionFile.disabled = false;
    }

    submissionDialog.close();
    notifySubmissionChange();
    showFeedback(assignmentFeedback, "File submitted. Faculty can now download it in this preview.");
    await refreshStudentSubmissions();
});

window.addEventListener("storage", (event) => {
    if (event.key === facultyStoreKey || event.key === null) {
        renderStudentAttendance();
        renderStudentAssignments();
    }
});
window.addEventListener("pageshow", renderStudentAttendance);
renderStudentAttendance();
refreshStudentSubmissions();
