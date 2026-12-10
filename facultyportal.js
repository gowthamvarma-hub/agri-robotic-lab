"use strict";

(() => {
    const { queueStatuses, dateKey, isDate, validateDate, requiredText, validateFile, activeLoan,
        inventoryStatus, reviewLoan, saveItem, removeItem, matchesFilter, seed,
        submissionId, listSubmissions, setSubmissionReview, downloadSubmission, watchSubmissions } = FacultyPortalData;

    const storeKey = "agrm-faculty-portal-v1";
    const studentKey = "agrm-student-portal-preview-requests-v1";
    const get = (id) => document.getElementById(id);
    const make = (tag, value = "", className = "") => {
        const node = document.createElement(tag);
        node.textContent = value;
        if (className) node.className = className;
        return node;
    };
    const format = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
    const formatDate = (value) => isDate(value) ? format.format(new Date(value + "T00:00:00")) : "—";
    const uniqueId = () => crypto.randomUUID();
    const filters = { requests: {}, history: {}, materials: {} };

    function read(key, fallback) {
        try {
            return JSON.parse(localStorage.getItem(key)) ?? fallback;
        } catch {
            return fallback;
        }
    }

    function readState() {
        const stored = read(storeKey, null);
        return stored && Array.isArray(stored.items) && Array.isArray(stored.loans)
            && Array.isArray(stored.assignments) && stored.attendance && stored.submissions ? stored : seed();
    }

    function withStudentRequests(state) {
        const incoming = read(studentKey, []);
        if (!Array.isArray(incoming)) return state;
        for (const request of incoming) {
            if (!request || !isDate(request.expectedReturn)) continue;
            const item = state.items.find((entry) => entry.id === request.itemId);
            const id = request.id || "student:" + request.itemId;
            if (!item || state.loans.some((loan) => loan.id === id)) continue;
            state.loans.unshift({ id, itemId: item.id, itemName: item.name, student: "Student preview",
                status: "pending", expectedReturn: request.expectedReturn, issued: "", returned: "" });
        }
        return state;
    }

    let state = withStudentRequests(readState());

    function update(change) {
        const next = withStudentRequests(readState());
        change(next);
        try {
            localStorage.setItem(storeKey, JSON.stringify(next));
        } catch {
            throw new Error("Changes could not be saved. Check that browser storage is available.");
        }
        state = next;
    }

    function feedback(id, message, error = false) {
        const target = get(id);
        target.textContent = message;
        target.dataset.error = String(error);
    }

    function bindForm(id, handle, feedbackId) {
        const form = get(id);
        for (const button of form.querySelectorAll('button[type="submit"], button[type="reset"]')) button.disabled = false;
        form.addEventListener("submit", async (event) => {
            event.preventDefault();
            try {
                await handle(form);
            } catch (error) {
                feedback(feedbackId, error.message, true);
            }
        });
        return form;
    }

    function table(id, records, render) {
        const body = get(id).querySelector("tbody");
        if (!records.length) {
            const row = make("tr");
            const message = make("td", "No matching records.");
            message.colSpan = get(id).querySelectorAll("thead th").length;
            row.append(message);
            body.replaceChildren(row);
            return;
        }
        body.replaceChildren(...records.map(render));
    }

    function row(title, note, ...cells) {
        const entry = make("tr");
        const head = make("th", title);
        head.scope = "row";
        if (note) head.append(make("small", note, "row-note"));
        entry.append(head);
        for (const value of cells) {
            const cell = make("td");
            cell.append(value);
            entry.append(cell);
        }
        return entry;
    }

    function status(text, tone) {
        return make("span", text, "status status-" + tone);
    }

    function action(label, handler, primary = false) {
        const button = make("button", label, primary ? "button-primary" : "button-outline");
        button.type = "button";
        button.addEventListener("click", handler);
        return button;
    }

    function actions(...buttons) {
        const container = make("div", "", "row-actions");
        container.append(...buttons);
        return container;
    }

    const loanLabels = {
        pending: ["Pending", "pending"],
        approved: ["Approved · Reserved", "neutral"],
        issued: ["Issued", "success"],
        rejected: ["Rejected", "rejected"],
        returned: ["Returned", "success"]
    };
    const itemLabels = { Available: "success", Reserved: "neutral", Issued: "pending", Unavailable: "neutral" };
    const actionDialog = get("faculty-action-dialog");
    const actionDialogForm = get("faculty-action-dialog-form");
    const cancelConfirmation = get("faculty-action-dialog-cancel");
    let confirmAction = null;

    function showConfirmation({ title, summary, label, apply, expectedReturn = null, recordReturn = false }) {
        confirmAction = apply;
        actionDialogForm.reset();
        get("faculty-action-dialog-title").textContent = title;
        get("faculty-action-dialog-summary").textContent = summary;
        get("faculty-action-dialog-submit").textContent = label;
        get("loan-due-field").hidden = expectedReturn === null;
        get("loan-condition-field").hidden = !recordReturn;
        get("loan-availability-field").hidden = true;
        get("loan-expected-return").min = dateKey();
        get("loan-expected-return").value = expectedReturn ?? "";
        get("loan-available-date").min = dateKey();
        feedback("faculty-action-dialog-feedback", "");
        actionDialog.showModal();
        cancelConfirmation.focus();
    }

    get("loan-return-condition").addEventListener("change", () => {
        get("loan-availability-field").hidden = get("loan-return-condition").value !== "Under repair";
    });
    cancelConfirmation.addEventListener("click", () => actionDialog.close());
    actionDialog.addEventListener("close", () => { confirmAction = null; });
    actionDialogForm.addEventListener("submit", (event) => {
        event.preventDefault();
        if (!actionDialog.open || !confirmAction) return;
        try {
            confirmAction();
            actionDialog.close();
        } catch (error) {
            feedback("faculty-action-dialog-feedback", error.message, true);
        }
    });

    function showLoanDialog(loan, command) {
        const [title, label, summary] = {
            approve: ["Approve this request?", "Approve request", "Approval reserves the item for this scholar."],
            reject: ["Reject this request?", "Confirm rejection", "The scholar will see the request as Rejected."],
            issue: ["Issue this item?", "Confirm issue", "Confirm handover to record the issue date."],
            return: ["Record this return?", "Record return", "Check the item’s condition before recording the return."]
        }[command];
        showConfirmation({
            title,
            summary: loan.itemName + " · " + loan.student + ". " + summary,
            label,
            expectedReturn: command === "issue" ? loan.expectedReturn : null,
            recordReturn: command === "return",
            apply() {
                update((next) => reviewLoan(next, loan.id, command, {
                    expectedReturn: get("loan-expected-return").value,
                    condition: get("loan-return-condition").value,
                    availableDate: get("loan-available-date").value
                }));
                feedback("requests-feedback", "Lending record updated.");
                renderLending();
            }
        });
    }

    function lendingActions(loan) {
        if (loan.status === "pending") return actions(
            action("Approve", () => showLoanDialog(loan, "approve"), true),
            action("Reject", () => showLoanDialog(loan, "reject"))
        );
        if (loan.status === "approved") return action("Issue item", () => showLoanDialog(loan, "issue"), true);
        return action("Record return", () => showLoanDialog(loan, "return"));
    }

    function renderLending() {
        const visible = (loan, filter) => matchesFilter(loan.itemName, loan.expectedReturn, filters[filter]);
        table("requests", state.loans.filter((loan) => queueStatuses.has(loan.status) && visible(loan, "requests")), (loan) =>
            row(loan.itemName, loan.itemId, loan.student, formatDate(loan.expectedReturn), status(...loanLabels[loan.status]), lendingActions(loan)));
        table("history", state.loans.filter((loan) => !["pending", "approved"].includes(loan.status) && visible(loan, "history")), (loan) =>
            row(loan.itemName, "", loan.student, status(...loanLabels[loan.status]), formatDate(loan.issued),
                formatDate(loan.expectedReturn), formatDate(loan.returned)));

        table("inventory", state.items.filter((item) => !item.archived), (item) => {
            const availability = inventoryStatus(state, item);
            const loan = activeLoan(state, item.id);
            const available = availability === "Issued" ? formatDate(loan.expectedReturn)
                : availability === "Reserved" ? "Awaiting handover"
                : availability === "Unavailable" ? (item.availableDate ? formatDate(item.availableDate) : "Date to be confirmed")
                : "—";
            return row(item.name, item.type + " · " + item.id, item.condition, status(availability, itemLabels[availability]),
                available, actions(action("Edit", () => editItem(item)), action("Remove", () => confirmRemoveItem(item))));
        });

        get("overview").querySelector('[href="#requests"] strong').textContent = state.loans.filter((loan) => loan.status === "pending").length;
        const issued = state.loans.filter((loan) => loan.status === "issued");
        const issuedCard = get("overview").querySelector('[href="#history"]');
        issuedCard.querySelector("strong").textContent = issued.length;
        const nextReturn = issued.map((loan) => loan.expectedReturn).sort()[0];
        issuedCard.querySelector("small").textContent = nextReturn ? "Next return on " + formatDate(nextReturn) : "No items currently issued";
    }

    function confirmRemoveItem(item) {
        showConfirmation({
            title: "Remove this item?",
            summary: item.name + " will be removed from the catalog. Its lending history will be kept.",
            label: "Confirm removal",
            apply() {
                update((next) => removeItem(next, item.id));
                feedback("inventory-feedback", "Item removed from the catalog.");
                renderLending();
            }
        });
    }

    let editingId = "";
    const itemEditor = bindForm("item-editor", (form) => {
        update((next) => saveItem(next, {
            name: get("item-name").value,
            id: get("item-id").value,
            type: get("item-type").value,
            condition: get("item-condition").value,
            availableDate: get("item-availability").value,
            description: get("item-description").value
        }, editingId));
        feedback("inventory-feedback", editingId ? "Inventory item updated." : "Item added to inventory.");
        resetItemEditor();
        form.closest("details").open = false;
        renderLending();
    }, "inventory-feedback");

    const cancelEdit = action("Cancel edit", () => {
        resetItemEditor();
        itemEditor.closest("details").open = false;
    });
    itemEditor.append(cancelEdit);
    resetItemEditor();

    function resetItemEditor() {
        editingId = "";
        itemEditor.reset();
        get("item-id").readOnly = false;
        itemEditor.closest("details").querySelector("summary").textContent = "Add an item";
        itemEditor.querySelector('[type="submit"]').textContent = "Add to inventory";
        cancelEdit.hidden = true;
    }

    function editItem(item) {
        editingId = item.id;
        get("item-name").value = item.name;
        get("item-id").value = item.id;
        get("item-id").readOnly = true;
        get("item-type").value = item.type;
        get("item-condition").value = item.condition;
        get("item-availability").value = item.availableDate;
        get("item-description").value = item.description;
        const editor = itemEditor.closest("details");
        editor.querySelector("summary").textContent = "Edit inventory item";
        itemEditor.querySelector('[type="submit"]').textContent = "Save changes";
        cancelEdit.hidden = false;
        editor.open = true;
        get("item-name").focus();
    }

    const attendanceDate = get("attendance-date");
    const roster = [...get("attendance").querySelectorAll("tbody tr")].map((entry) => ({
        id: entry.cells[1].textContent.trim(), name: entry.cells[0].textContent.trim(), control: entry.querySelector('[role="switch"]')
    }));
    const scholarNames = new Map(roster.map(({ id, name }) => [id, name]));

    function loadAttendance() {
        const record = state.attendance[attendanceDate.value] || {};
        for (const { id, control } of roster) control.checked = record[id] !== false;
    }

    attendanceDate.max = dateKey();
    attendanceDate.value = dateKey();
    attendanceDate.addEventListener("change", () => {
        loadAttendance();
        feedback("attendance-feedback", "");
    });
    get("attendance-all").disabled = false;
    get("attendance-all").addEventListener("click", () => {
        showConfirmation({
            title: "Mark all scholars present?",
            summary: "This sets all " + roster.length + " switches to Present. Use Save attendance to record the change.",
            label: "Mark all present",
            apply() {
                for (const { control } of roster) control.checked = true;
                feedback("attendance-feedback", "All scholars marked Present. Save attendance to record the change.");
            }
        });
    });
    get("attendance-save").disabled = false;
    get("attendance-save").addEventListener("click", () => {
        try {
            const date = validateDate(attendanceDate.value, "", "attendance date");
            if (date > dateKey()) throw new Error("Attendance date cannot be in the future.");
            const records = Object.fromEntries(roster.map(({ id, control }) => [id, control.checked]));
            const present = Object.values(records).filter(Boolean).length;
            showConfirmation({
                title: "Save attendance?",
                summary: formatDate(date) + " · " + present + " present · " + (roster.length - present) + " absent",
                label: "Save attendance",
                apply() {
                    update((next) => { next.attendance[date] = records; });
                    feedback("attendance-feedback", "Attendance saved for " + formatDate(date) + ".");
                }
            });
        } catch (error) {
            feedback("attendance-feedback", error.message, true);
        }
    });

    const allScholars = get("assignment-select-all");
    const picker = allScholars.closest(".checkbox-list");
    const allLabel = allScholars.closest("label");
    picker.replaceChildren(allLabel);
    const recipients = roster.map(({ id, name }) => {
        const input = make("input");
        input.type = "checkbox";
        input.value = id;
        const label = make("label");
        label.append(input, name);
        picker.append(label);
        input.addEventListener("change", syncRecipientSelect);
        return input;
    });

    function syncRecipientSelect() {
        const count = recipients.filter((input) => input.checked).length;
        allScholars.checked = count === recipients.length;
        allScholars.indeterminate = count > 0 && count < recipients.length;
    }

    allScholars.disabled = false;
    allScholars.addEventListener("change", () => {
        for (const input of recipients) input.checked = allScholars.checked;
    });

    bindForm("assignment-editor", (form) => {
        const title = requiredText(get("assignment-title").value, "an assignment title");
        const due = validateDate(get("assignment-deadline").value, dateKey(), "due date");
        const instructions = requiredText(get("assignment-instructions").value, "assignment instructions");
        const selected = recipients.filter((input) => input.checked).map((input) => input.value);
        if (!selected.length) throw new Error("Select at least one scholar.");
        update((next) => next.assignments.unshift({ id: uniqueId(), title, due, instructions, recipients: selected }));
        form.reset();
        syncRecipientSelect();
        form.closest("details").open = false;
        feedback("assignments-feedback", "Assignment published in this preview for " + selected.length + " scholar(s).");
        renderAssignments();
    }, "assignments-feedback");

    let assignmentFiles = new Map();
    const notifySubmissionChange = watchSubmissions(refreshAssignmentSubmissions);

    async function refreshAssignmentSubmissions() {
        try {
            assignmentFiles = new Map((await listSubmissions()).map((submission) => [submission.id, submission]));
            renderAssignments();
        } catch (error) {
            feedback("assignments-feedback", error.message, true);
        }
    }

    function renderAssignments() {
        const allocated = state.assignments.flatMap((assignment) => assignment.recipients.map((id) => ({ assignment, id })));
        let awaitingReview = 0;
        table("assignments", allocated, ({ assignment, id }) => {
            const key = submissionId(assignment.id, id);
            const scholarName = scholarNames.get(id) || id;
            const file = assignmentFiles.get(key);
            const submission = file || state.submissions[key];
            if (!submission) return row(assignment.title, "Due " + formatDate(assignment.due), scholarName,
                status("Not submitted", "pending"), "Awaiting submission", "—");

            if (!submission.checked) awaitingReview += 1;
            const submitted = make("div");
            submitted.append(status("Submitted", "success"));

            const fileButton = action(file ? "Download file" : "Sample file", async () => {
                try {
                    await downloadSubmission(key, file.revision, scholarName + "- " + assignment.title);
                } catch (error) {
                    feedback("assignments-feedback", error.message, true);
                }
            });
            fileButton.disabled = !file;

            const reviewButton = action(submission.checked ? "Mark unchecked" : "Mark checked", async () => {
                try {
                    if (file) {
                        await setSubmissionReview(key, file.revision, !submission.checked);
                        notifySubmissionChange();
                        await refreshAssignmentSubmissions();
                    } else {
                        update((next) => { next.submissions[key].checked = !next.submissions[key].checked; });
                        renderAssignments();
                    }
                    feedback("assignments-feedback", "Review status updated.");
                } catch (error) {
                    feedback("assignments-feedback", error.message, true);
                }
            }, !submission.checked);
            return row(assignment.title, "Due " + formatDate(assignment.due), scholarName,
                submitted, status(submission.checked ? "Checked" : "Unchecked", submission.checked ? "success" : "neutral"),
                actions(fileButton, reviewButton));
        });
        get("overview").querySelector('[href="#assignments"] strong').textContent = awaitingReview;
    }

    const materialList = get("materials").querySelector(".material-list");
    const sampleMaterials = [...materialList.children].map((entry) => ({
        title: entry.querySelector("strong").textContent,
        uploaded: entry.querySelector("time").dateTime,
        type: entry.querySelector(".file-type").textContent
    }));
    let savedMaterials = [];
    let databasePromise;

    function materialsDatabase() {
        if (!databasePromise) {
            databasePromise = new Promise((resolve, reject) => {
                const request = indexedDB.open("agrm-faculty-portal-files", 1);
                request.onupgradeneeded = () => request.result.createObjectStore("materials", { keyPath: "id" });
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(new Error("Browser file storage is unavailable. Open the portal through Live Server."));
            });
        }
        return databasePromise;
    }

    async function materialOperation(mode, callback) {
        const db = await materialsDatabase();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction("materials", mode);
            const request = callback(transaction.objectStore("materials"));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onerror = transaction.onabort = () => reject(new Error("The browser could not save or read this file."));
        });
    }

    function renderMaterials() {
        const filtered = [...savedMaterials, ...sampleMaterials]
            .filter((material) => matchesFilter(material.title, material.uploaded, filters.materials))
            .sort((first, second) => second.uploaded.localeCompare(first.uploaded));
        const entries = filtered.map((material) => {
            const entry = make("li");
            const details = make("div", "", "material-name");
            details.append(make("strong", material.title), make("small", "Uploaded " + formatDate(material.uploaded)));
            const download = action(material.id ? "Download" : "Sample", async () => {
                try {
                    const content = await materialOperation("readonly", (store) => store.get(material.id));
                    if (!content?.file) throw new Error("This file could not be found.");
                    const url = URL.createObjectURL(content.file);
                    const anchor = make("a");
                    anchor.href = url;
                    anchor.download = content.file.name;
                    document.body.append(anchor);
                    anchor.click();
                    anchor.remove();
                    setTimeout(() => URL.revokeObjectURL(url), 30000);
                } catch (error) {
                    feedback("materials-feedback", error.message, true);
                }
            });
            download.disabled = !material.id;
            entry.append(make("span", material.type, "file-type"), details, download);
            return entry;
        });
        materialList.replaceChildren(...(entries.length ? entries : [make("li", "No matching files.")]));
    }

    async function loadMaterials() {
        const stored = await materialOperation("readonly", (store) => store.getAll());
        savedMaterials = stored.map(({ id, title, type, uploaded }) => ({ id, title, type, uploaded }));
        renderMaterials();
    }

    get("material-file").disabled = false;
    bindForm("material-editor", async (form) => {
        const title = requiredText(get("material-title").value, "a material title");
        const file = get("material-file").files[0];
        validateFile(file);
        const record = { id: uniqueId(), title, uploaded: dateKey(), type: file.name.split(".").at(-1).toUpperCase(), file };
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        try {
            await materialOperation("readwrite", (store) => store.add(record));
            await loadMaterials();
            form.reset();
            form.closest("details").open = false;
            feedback("materials-feedback", "Material uploaded to this browser.");
        } finally {
            submit.disabled = false;
        }
    }, "materials-feedback");

    function bindFilters(section, readFilters, render) {
        const form = bindForm(section + "-filters", () => {
            const next = readFilters();
            if (next.from && next.to && next.from > next.to) {
                throw new Error("The end date must be on or after the start date.");
            }
            filters[section] = next;
            feedback(section + "-feedback", "");
            get(section).querySelector(".faculty-scroll").scrollTop = 0;
            render();
        }, section + "-feedback");
        form.addEventListener("reset", () => {
            filters[section] = {};
            feedback(section + "-feedback", "");
            render();
        });
    }

    for (const section of ["requests", "history"]) {
        bindFilters(section, () => {
            const date = get(section + "-date").value;
            return { term: get(section + "-search").value, from: date, to: date };
        }, renderLending);
    }

    bindFilters("materials", () => ({
        term: get("materials-search").value, from: get("materials-from").value, to: get("materials-to").value
    }), renderMaterials);

    window.addEventListener("storage", (event) => {
        if (![storeKey, studentKey].includes(event.key)) return;
        state = withStudentRequests(readState());
        renderLending();
        renderAssignments();
    });

    loadAttendance();
    renderLending();
    renderAssignments();
    refreshAssignmentSubmissions();
    renderMaterials();
    loadMaterials().catch((error) => feedback("materials-feedback", error.message, true));
})();
