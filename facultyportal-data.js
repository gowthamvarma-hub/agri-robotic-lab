"use strict";

(() => {
    const activeStatuses = new Set(["approved", "issued"]);
    const queueStatuses = new Set(["pending", ...activeStatuses]);

    function dateKey(value = new Date()) {
        return [String(value.getFullYear()).padStart(4, "0"),
            String(value.getMonth() + 1).padStart(2, "0"),
            String(value.getDate()).padStart(2, "0")].join("-");
    }

    function isDate(value) {
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const date = new Date(value + "T00:00:00");
        return Number.isFinite(date.getTime()) && dateKey(date) === value;
    }

    function validateDate(value, minimum, label) {
        if (!isDate(value)) throw new Error("Enter a valid " + label + ".");
        if (minimum && value < minimum) throw new Error(label[0].toUpperCase() + label.slice(1) + " must be today or later.");
        return value;
    }

    function requiredText(value, label) {
        const text = value.trim();
        if (!text) throw new Error("Enter " + label + ".");
        return text;
    }

    function validateFile(file) {
        if (!file || !/\.(pdf|docx?|pptx?)$/i.test(file.name)) {
            throw new Error("Choose a PDF, Word document, or PowerPoint presentation.");
        }
        if (!file.size) throw new Error("The selected file is empty.");
    }

    let submissionDatabase;

    function openSubmissionDatabase() {
        if (!submissionDatabase) {
            submissionDatabase = new Promise((resolve, reject) => {
                if (!globalThis.indexedDB) {
                    reject(new Error("Assignment file storage is unavailable. Open both portals through Live Server."));
                    return;
                }
                const request = indexedDB.open("agrm-portal-assignment-files", 1);
                request.onupgradeneeded = () => request.result.createObjectStore("submissions", { keyPath: "id" });
                request.onsuccess = () => {
                    const db = request.result;
                    db.onversionchange = () => {
                        db.close();
                        submissionDatabase = null;
                    };
                    resolve(db);
                };
                request.onerror = () => reject(new Error("The browser could not open assignment file storage."));
            }).catch((error) => {
                submissionDatabase = null;
                throw error;
            });
        }
        return submissionDatabase;
    }

    async function submissionTransaction(mode, operation) {
        const db = await openSubmissionDatabase();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction("submissions", mode);
            const request = operation(transaction.objectStore("submissions"));
            transaction.oncomplete = () => resolve(request.result);
            transaction.onabort = () => reject(new Error("The browser could not save or read the assignment file."));
        });
    }

    function submissionId(assignmentId, scholarId) {
        return assignmentId + ":" + scholarId;
    }

    async function listSubmissions() {
        const records = await submissionTransaction("readonly", (store) => store.getAll());
        return records.map(({ file, ...record }) => ({ ...record, fileName: file.name }));
    }

    function saveSubmission(assignmentId, scholarId, file) {
        validateFile(file);
        return submissionTransaction("readwrite", (store) => store.put({
            id: submissionId(assignmentId, scholarId), assignmentId, scholarId, file,
            revision: crypto.randomUUID(), checked: false
        }));
    }

    async function setSubmissionReview(id, revision, checked) {
        let changed = false;
        await submissionTransaction("readwrite", (store) => {
            const request = store.get(id);
            request.addEventListener("success", () => {
                const current = request.result;
                if (!current || current.revision !== revision) return;
                store.put({ ...current, checked });
                changed = true;
            });
            return request;
        });
        if (!changed) throw new Error("This submission changed. Download the current file before reviewing it.");
    }

    async function downloadSubmission(id, revision, downloadName = "") {
        const submission = await submissionTransaction("readonly", (store) => store.get(id));
        if (!submission || submission.revision !== revision) {
            throw new Error("This submission changed. Select its current file and try again.");
        }
        const originalName = submission.file.name;
        const extensionStart = originalName.lastIndexOf(".");
        const extension = extensionStart >= 0 ? originalName.slice(extensionStart) : "";
        const safeName = downloadName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
            .replace(/\s+/g, " ").trim().slice(0, 180)
            .replace(/[\uD800-\uDBFF]$/, "").replace(/[. ]+$/, "");
        const url = URL.createObjectURL(submission.file);
        const link = document.createElement("a");
        link.href = url;
        link.download = safeName ? safeName + extension : originalName;
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    function watchSubmissions(refresh) {
        const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("agrm-assignment-submissions") : null;
        channel?.addEventListener("message", refresh);
        window.addEventListener("focus", refresh);
        return () => channel?.postMessage("changed");
    }

    function activeLoan(state, itemId) {
        return state.loans.find((loan) => loan.itemId === itemId && activeStatuses.has(loan.status));
    }

    function inventoryStatus(state, item) {
        if (item.archived) return "Removed";
        const loan = activeLoan(state, item.id);
        if (loan) return loan.status === "issued" ? "Issued" : "Reserved";
        return item.condition === "Under repair" ? "Unavailable" : "Available";
    }

    function reviewLoan(state, loanId, action, options = {}) {
        const today = options.today || dateKey();
        const loan = state.loans.find((entry) => entry.id === loanId);
        if (!loan) throw new Error("This request is no longer available.");
        const item = state.items.find((entry) => entry.id === loan.itemId);
        if (!item) throw new Error("The requested item could not be found.");

        switch (action) {
            case "approve":
                if (loan.status !== "pending") throw new Error("Only pending requests can be approved.");
                if (inventoryStatus(state, item) !== "Available") {
                    throw new Error("This item is unavailable or already reserved.");
                }
                loan.status = "approved";
                break;
            case "reject":
                if (loan.status !== "pending") throw new Error("Only pending requests can be rejected.");
                loan.status = "rejected";
                break;
            case "issue":
                if (loan.status !== "approved") throw new Error("Approve the request before issuing the item.");
                if (item.archived || item.condition !== "Good" || activeLoan(state, item.id)?.id !== loan.id) {
                    throw new Error("This item cannot be issued in its current condition or reservation state.");
                }
                loan.expectedReturn = validateDate(options.expectedReturn || loan.expectedReturn, today, "expected return date");
                loan.issued = today;
                loan.status = "issued";
                break;
            case "return":
                if (loan.status !== "issued") throw new Error("Only issued items can be returned.");
                if (today < loan.issued) throw new Error("Return date cannot be before the issue date.");
                if (!["Good", "Under repair"].includes(options.condition)) throw new Error("Select the return condition.");
                item.condition = options.condition;
                item.availableDate = options.condition === "Under repair" && options.availableDate
                    ? validateDate(options.availableDate, today, "expected availability date") : "";
                loan.returned = today;
                loan.status = "returned";
                break;
            default:
                throw new Error("Unknown lending action.");
        }
        return loan;
    }

    function saveItem(state, values, editingId = "", today = dateKey()) {
        const name = requiredText(values.name, "an item name");
        const id = requiredText(values.id, "an inventory ID").toUpperCase();
        if (!["Instrument", "Book"].includes(values.type)) throw new Error("Select an item type.");
        if (!["Good", "Under repair"].includes(values.condition)) throw new Error("Select an item condition.");
        const existing = state.items.find((item) => item.id === editingId && !item.archived);
        if (editingId && !existing) throw new Error("This inventory record no longer exists.");
        if (existing && id !== existing.id) throw new Error("Inventory IDs cannot change after creation.");
        if (!existing && state.items.some((item) => item.id === id)) throw new Error("This inventory ID is already in use.");
        if (existing && activeLoan(state, id) && values.condition !== existing.condition) {
            throw new Error("Record the return before changing this item's condition.");
        }
        const availableDate = values.condition === "Under repair" && values.availableDate
            ? validateDate(values.availableDate, today, "expected availability date") : "";
        const record = { id, name, type: values.type, condition: values.condition, availableDate, description: values.description.trim() };
        if (existing) Object.assign(existing, record);
        else state.items.unshift(record);
        return record;
    }

    function removeItem(state, itemId) {
        const item = state.items.find((entry) => entry.id === itemId && !entry.archived);
        if (!item) throw new Error("This item is no longer in the catalog.");
        if (state.loans.some((loan) => loan.itemId === itemId && queueStatuses.has(loan.status))) {
            throw new Error("Resolve pending requests and returns before removing this item.");
        }
        item.archived = true;
    }

    const normalize = (text) => text.trim().toLocaleLowerCase();

    function matchesFilter(name, date, { term = "", from = "", to = "" } = {}) {
        return normalize(name).includes(normalize(term))
            && (!from || (date && date >= from))
            && (!to || (date && date <= to));
    }

    function seed() {
        const items = [
            ["AGRM-INS-014", "Digital multimeter", "Instrument", "Good", "", "Used to measure voltage, current, and resistance for lab equipment and prototypes."],
            ["AGRM-INS-019", "Digital caliper", "Instrument", "Good", "", "Used to measure dimensions of lab components."],
            ["AGRM-INS-027", "Soil moisture probe", "Instrument", "Under repair", "2026-12-22", "Used to measure soil moisture during field trials."],
            ["AGRM-BK-008", "Principles of Farm Machinery", "Book", "Good", "", "Reference book on agricultural machinery."],
            ["AGRM-BK-012", "Farm Power and Machinery", "Book", "Good", "", "Reference book on farm power systems."]
        ].map(([id, name, type, condition, availableDate, description]) => ({ id, name, type, condition, availableDate, description }));
        const loans = [
            ["AGRM-INS-014", "Meera Rao", "pending", "2026-12-17"],
            ["AGRM-INS-019", "Arjun Sen", "pending", "2026-12-19"],
            ["AGRM-BK-012", "Nisha Das", "approved", "2026-12-21"],
            ["AGRM-BK-008", "Arjun Sen", "issued", "2026-12-18", "2026-12-08"],
            ["AGRM-INS-014", "Kavya Bose", "pending", "2026-12-20"],
            ["AGRM-INS-019", "Rohan Patel", "pending", "2026-12-23"],
            ["AGRM-INS-027", "Meera Rao", "rejected", "2026-12-12"],
            ["AGRM-INS-014", "Nisha Das", "returned", "2026-12-09", "2026-12-02", "2026-12-09"],
            ["AGRM-INS-019", "Kavya Bose", "returned", "2026-12-04", "2026-12-01", "2026-12-04"],
            ["AGRM-BK-012", "Rohan Patel", "returned", "2026-12-02", "2026-11-27", "2026-12-02"],
            ["AGRM-INS-014", "Tanya Roy", "rejected", "2026-11-28"]
        ].map(([itemId, student, status, expectedReturn, issued = "", returned = ""], index) => ({
            id: "sample-" + index, itemId, student, status, expectedReturn, issued, returned,
            itemName: items.find((item) => item.id === itemId).name
        }));
        const assignments = [
            { id: "weekly", title: "Weekly research progress report", due: "2026-12-16", instructions: "Summarize this week's work.", recipients: ["AGRM-RS-021"] },
            { id: "field", title: "Field test observations", due: "2026-12-05", instructions: "Record observations from the field test.", recipients: ["AGRM-RS-024", "AGRM-RS-029"] }
        ];
        return { items, loans, attendance: {}, assignments, submissions: {
            "field:AGRM-RS-024": { checked: false },
            "field:AGRM-RS-029": { checked: true }
        } };
    }

    globalThis.FacultyPortalData = {
        queueStatuses, dateKey, isDate, validateDate, requiredText, validateFile,
        activeLoan, inventoryStatus, reviewLoan, saveItem, removeItem, matchesFilter, seed,
        submissionId, listSubmissions, saveSubmission, setSubmissionReview, downloadSubmission, watchSubmissions
    };
})();
