"use strict";

(() => {
    const { get, dateKey, formatDate, validateDate, requiredText, matchesFilter, rpc, rows } = Portal;
    const empty = () => ({ scholars: [], loans: [], items: [], assignments: [], recipients: [], submissions: [], materials: [] });
    const filters = { requests: {}, history: {}, materials: {} };
    const loanLabels = {
        pending: ["Pending", "pending"], approved: ["Approved · Reserved", "neutral"],
        issued: ["Issued", "success"], rejected: ["Rejected", "rejected"], returned: ["Returned", "success"]
    };
    const itemLabels = { Available: "success", Reserved: "neutral", Issued: "pending", Unavailable: "neutral" };
    let state = empty();
    let facultyId = null;
    let refresh;
    let lastSnapshot = null;
    let names = new Map();
    const activeScholars = () => state.scholars.filter((scholar) => scholar.active && scholar.auth_user_id);

    function make(tag, text = "", className = "") {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function feedback(section, message, error = false) {
        const target = get(section + "-feedback");
        target.textContent = message;
        target.dataset.error = String(error);
    }

    function table(section, records, render) {
        const panel = get(section);
        const body = panel.querySelector("tbody");
        if (records.length) {
            body.replaceChildren(...records.map(render));
            return;
        }
        const entry = make("tr");
        const cell = make("td", "No matching records.");
        cell.colSpan = panel.querySelectorAll("thead th").length;
        entry.append(cell);
        body.replaceChildren(entry);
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

    const status = (text, tone) => make("span", text, "status status-" + tone);
    const scholarName = (id) => names.get(id) || "Scholar unavailable";
    const stat = (section) => get("overview").querySelector('[href="#' + section + '"]');

    function action(label, handle, primary = false) {
        const button = make("button", label, primary ? "button-primary" : "button-outline");
        button.type = "button";
        button.addEventListener("click", handle);
        return button;
    }

    function actions(...buttons) {
        const controls = make("div", "", "row-actions");
        controls.append(...buttons);
        return controls;
    }

    async function run(control, section, handle) {
        const actor = facultyId;
        if (!actor || control.disabled) return;
        control.disabled = true;
        feedback(section, "");
        try {
            await handle(actor);
        } catch (error) {
            if (actor === facultyId) {
                feedback(section, error.message, true);
                if (error.code === "40001") void refresh();
            }
        } finally {
            control.disabled = false;
        }
    }

    function bindForm(id, section, handle) {
        const form = get(id);
        const submit = form.querySelector('[type="submit"]');
        submit.disabled = false;
        form.addEventListener("submit", (event) => {
            event.preventDefault();
            void run(submit, section, (actor) => handle(form, actor));
        });
        return form;
    }

    const dialog = get("faculty-action-dialog");
    const dialogForm = get("faculty-action-dialog-form");
    const dialogSubmit = get("faculty-action-dialog-submit");
    const dialogCancel = get("faculty-action-dialog-cancel");
    const dueField = get("loan-expected-return");
    const returnCondition = get("loan-return-condition");
    const repairDate = get("loan-available-date");
    let confirmAction;

    function confirm({ title, summary, label, apply, due = null, returning = false }) {
        if (dialog.open) return;
        confirmAction = apply;
        dialogForm.reset();
        get("faculty-action-dialog-title").textContent = title;
        get("faculty-action-dialog-summary").textContent = summary;
        dialogSubmit.textContent = label;
        get("loan-due-field").hidden = due === null;
        get("loan-condition-field").hidden = !returning;
        get("loan-availability-field").hidden = true;
        dueField.min = repairDate.min = dateKey();
        dueField.value = due ?? "";
        feedback("faculty-action-dialog", "");
        dialog.showModal();
    }

    returnCondition.addEventListener("change", () => {
        get("loan-availability-field").hidden = returnCondition.value !== "Under repair";
    });
    dialogCancel.addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", (event) => { if (dialogSubmit.disabled) event.preventDefault(); });
    dialogForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (!dialog.open || dialogSubmit.disabled || !confirmAction) return;
        dialogCancel.disabled = true;
        try {
            await run(dialogSubmit, "faculty-action-dialog", async (actor) => {
                await confirmAction(actor);
                if (actor === facultyId) dialog.close();
            });
        } finally {
            dialogCancel.disabled = false;
        }
    });

    function showLoanDialog(loan, command) {
        const [title, label, summary] = {
            approve: ["Approve this request?", "Approve request", "Approval reserves the item for this scholar."],
            reject: ["Reject this request?", "Confirm rejection", "The scholar will see the request as rejected."],
            issue: ["Issue this item?", "Confirm issue", "Confirm handover to record the issue date."],
            return: ["Record this return?", "Record return", "Check the item’s condition before recording the return."]
        }[command];
        confirm({
            title, label, summary: loan.equipment_name + " · " + scholarName(loan.scholar_id) + ". " + summary,
            due: command === "issue" ? loan.expected_return_on : null, returning: command === "return",
            async apply(actor) {
                const args = { p_loan_id: loan.id, p_action: command };
                if (command === "issue") {
                    args.p_expected_return_on = validateDate(dueField.value, dateKey(), "expected return date");
                }
                if (command === "return") {
                    args.p_return_condition = returnCondition.value === "Good" ? "good" : "under_repair";
                    if (args.p_return_condition === "under_repair" && repairDate.value) {
                        args.p_expected_available_on = validateDate(repairDate.value, dateKey(), "expected availability date");
                    }
                }
                feedback("faculty-action-dialog", "Saving lending record…");
                await rpc("change_loan", args);
                if (actor !== facultyId) return;
                feedback("requests", "Lending record updated.");
                await refresh();
            }
        });
    }

    function lendingActions(loan) {
        if (loan.status === "issued") return action("Record return", () => showLoanDialog(loan, "return"));
        const pending = loan.status === "pending";
        return actions(action(pending ? "Approve" : "Issue item",
            () => showLoanDialog(loan, pending ? "approve" : "issue"), true),
        action("Reject", () => showLoanDialog(loan, "reject")));
    }

    function renderLending() {
        const matches = (loan, section) => matchesFilter(loan.equipment_name, loan.expected_return_on, filters[section]);
        const codes = new Map(state.items.map((item) => [item.id, item.asset_code]));
        const history = (loan) => ["issued", "returned", "rejected"].includes(loan.status);
        table("requests", state.loans.filter((loan) => !["returned", "rejected"].includes(loan.status) && matches(loan, "requests")), (loan) =>
            row(loan.equipment_name, codes.get(loan.equipment_id), scholarName(loan.scholar_id),
                formatDate(loan.expected_return_on), status(...loanLabels[loan.status]), lendingActions(loan)));
        table("history", state.loans.filter((loan) => history(loan) && matches(loan, "history")), (loan) =>
            row(loan.equipment_name, "", scholarName(loan.scholar_id), status(...loanLabels[loan.status]),
                formatDate(loan.issued_at), formatDate(loan.expected_return_on), formatDate(loan.returned_at)));
        table("inventory", state.items, (item) => {
            const available = item.availableDate ? formatDate(item.availableDate)
                : item.availability === "Unavailable" ? "Date to be confirmed" : "—";
            return row(item.name, (item.item_type === "book" ? "Book" : "Instrument") + " · " + item.asset_code,
                Portal.conditionLabel(item.condition), status(item.availability, itemLabels[item.availability]), available,
                actions(action("Edit", () => editItem(item)), action("Remove", () => removeItem(item))));
        });
        stat("requests").querySelector("strong").textContent = state.loans.filter((loan) => loan.status === "pending").length;
        const issued = state.loans.filter((loan) => loan.status === "issued");
        const next = issued.map((loan) => loan.expected_return_on).sort()[0];
        stat("history").querySelector("strong").textContent = issued.length;
        stat("history").querySelector("small").textContent = next ? "Next return on " + formatDate(next) : "No items currently issued";
    }

    let editingId;
    const itemEditor = bindForm("item-editor", "inventory", async (form, actor) => {
        const condition = get("item-condition").value === "Good" ? "good" : "under_repair";
        const expected = get("item-availability").value;
        const record = {
            name: requiredText(get("item-name").value, "an item name"),
            item_type: get("item-type").value.toLowerCase(),
            condition,
            expected_available_on: condition === "under_repair" && expected
                ? validateDate(expected, dateKey(), "expected availability date") : null,
            description: get("item-description").value.trim()
        };
        const id = editingId;
        if (id) {
            const updated = await Portal.result(Portal.from("equipment").update(record)
                .eq("id", id).is("archived_at", null).select("id"));
            if (!updated.length) throw new Error("This item is no longer editable. Refresh the inventory.");
        } else {
            record.asset_code = requiredText(get("item-id").value, "an inventory ID").toUpperCase();
            await Portal.result(Portal.from("equipment").insert(record));
        }
        if (actor !== facultyId) return;
        feedback("inventory", id ? "Inventory item updated." : "Item added to inventory.");
        resetItem();
        form.closest("details").open = false;
        await refresh();
    });

    const cancelEdit = action("Cancel edit", () => {
        resetItem();
        itemEditor.closest("details").open = false;
    });
    itemEditor.append(cancelEdit);
    resetItem();

    function resetItem() {
        editingId = null;
        itemEditor.reset();
        get("item-id").readOnly = false;
        itemEditor.closest("details").querySelector("summary").textContent = "Add an item";
        itemEditor.querySelector('[type="submit"]').textContent = "Add to inventory";
        cancelEdit.hidden = true;
    }

    function editItem(item) {
        editingId = item.id;
        get("item-name").value = item.name;
        get("item-id").value = item.asset_code;
        get("item-id").readOnly = true;
        get("item-type").value = item.item_type === "book" ? "Book" : "Instrument";
        get("item-condition").value = Portal.conditionLabel(item.condition);
        get("item-availability").min = dateKey();
        get("item-availability").value = item.expected_available_on || "";
        get("item-description").value = item.description;
        const details = itemEditor.closest("details");
        details.querySelector("summary").textContent = "Edit inventory item";
        itemEditor.querySelector('[type="submit"]').textContent = "Save changes";
        cancelEdit.hidden = false;
        details.open = true;
        get("item-name").focus();
    }

    function removeItem(item) {
        confirm({
            title: "Remove this item?", summary: item.name + " will be removed from the catalog. Its lending history will be kept.",
            label: "Confirm removal",
            async apply(actor) {
                await rpc("archive_equipment", { p_equipment_id: item.id });
                if (actor !== facultyId) return;
                feedback("inventory", "Item removed from the catalog.");
                await refresh();
            }
        });
    }

    const attendanceDate = get("attendance-date");
    const markAll = get("attendance-all");
    const saveAttendance = get("attendance-save");
    const drafts = new Map();
    let attendanceRequest = 0;
    let loadedDate = null;
    let recorded = new Map();
    attendanceDate.max = attendanceDate.value = dateKey();

    function currentDraft() {
        const date = attendanceDate.value;
        if (!drafts.has(date)) drafts.set(date, new Map());
        return drafts.get(date);
    }

    function renderAttendance() {
        const eligible = activeScholars();
        const isLoaded = loadedDate === attendanceDate.value;
        markAll.disabled = saveAttendance.disabled = !isLoaded || !eligible.length;
        const draft = drafts.get(attendanceDate.value);
        table("attendance", isLoaded ? eligible : [], (scholar) => {
            const label = make("label", "", "attendance-switch");
            const control = make("input");
            control.type = "checkbox";
            control.setAttribute("role", "switch");
            control.setAttribute("aria-label", scholar.display_name + " present");
            control.checked = draft?.get(scholar.id) ?? recorded.get(scholar.id) ?? true;
            control.addEventListener("change", () => currentDraft().set(scholar.id, control.checked));
            const decoration = [make("span", "", "switch-track"), make("span", "Present", "switch-status is-present"),
                make("span", "Absent", "switch-status is-absent")];
            for (const span of decoration) span.setAttribute("aria-hidden", "true");
            label.append(control, ...decoration);
            return row(scholar.display_name, "", scholar.scholar_code, label);
        });
    }

    async function loadAttendance({ interactive = false } = {}) {
        const actor = facultyId;
        const date = attendanceDate.value;
        const request = ++attendanceRequest;
        const current = () => actor === facultyId && request === attendanceRequest && date === attendanceDate.value;
        attendanceDate.max = dateKey();
        if (interactive) feedback("attendance", "Loading attendance…");
        try {
            validateDate(date, "", "attendance date");
            if (date > dateKey()) throw new Error("Attendance date cannot be in the future (IST).");
            const entries = await rows("attendance", "scholar_id,present", ["scholar_id"],
                (query) => query.eq("attendance_date", date));
            if (!current()) return;
            const next = new Map(entries.map((entry) => [entry.scholar_id, entry.present]));
            const changed = loadedDate !== date || recorded.size !== next.size ||
                entries.some((entry) => recorded.get(entry.scholar_id) !== entry.present);
            recorded = next;
            loadedDate = date;
            if (changed || interactive) renderAttendance();
            if (interactive) feedback("attendance", "");
        } catch (error) {
            if (current()) {
                loadedDate = null;
                renderAttendance();
                feedback("attendance", error.message, true);
            }
        }
    }

    attendanceDate.addEventListener("change", () => {
        loadedDate = null;
        renderAttendance();
        if (facultyId) void loadAttendance({ interactive: true });
    });
    markAll.addEventListener("click", () => {
        const date = attendanceDate.value;
        const eligible = activeScholars();
        confirm({
            title: "Mark all scholars present?", summary: "This sets " + eligible.length + " switches to Present for " + formatDate(date) + ".",
            label: "Mark all present",
            apply() {
                for (const scholar of eligible) currentDraft().set(scholar.id, true);
                renderAttendance();
                feedback("attendance", "All scholars marked present. Save attendance to record the change.");
            }
        });
    });
    saveAttendance.addEventListener("click", () => {
        const date = attendanceDate.value;
        const draft = drafts.get(date);
        const records = activeScholars().map(({ id }) => ({
            scholar_id: id, present: draft?.get(id) ?? recorded.get(id) ?? true
        }));
        const present = records.filter((entry) => entry.present).length;
        confirm({
            title: "Save attendance?",
            summary: formatDate(date) + " · " + present + " present · " + (records.length - present) + " absent",
            label: "Save attendance",
            async apply(actor) {
                feedback("faculty-action-dialog", "Saving attendance…");
                await rpc("save_attendance", { p_date: date, p_records: records });
                if (actor !== facultyId) return;
                drafts.delete(date);
                feedback("attendance", "Attendance saved for " + formatDate(date) + ".");
                await loadAttendance();
            }
        });
    });

    const allScholars = get("assignment-select-all");
    const picker = allScholars.closest(".checkbox-list");
    const allLabel = allScholars.closest("label");
    let recipientKey = null;

    function syncSelection() {
        const choices = [...picker.querySelectorAll("input")].filter((input) => input !== allScholars);
        const count = choices.filter((input) => input.checked).length;
        allScholars.checked = choices.length > 0 && count === choices.length;
        allScholars.indeterminate = count > 0 && count < choices.length;
        allScholars.disabled = !choices.length;
    }

    function renderRecipients() {
        const eligible = activeScholars();
        const nextKey = JSON.stringify(eligible.map(({ id, display_name }) => [id, display_name]));
        if (recipientKey === nextKey) return;
        recipientKey = nextKey;
        const selected = new Set([...picker.querySelectorAll('input[name="recipient"]:checked')].map((input) => input.value));
        const choices = eligible.map((scholar) => {
            const control = make("input");
            control.type = "checkbox";
            control.name = "recipient";
            control.value = scholar.id;
            control.checked = selected.has(scholar.id);
            control.addEventListener("change", syncSelection);
            const label = make("label");
            label.append(control, scholar.display_name);
            return label;
        });
        picker.replaceChildren(allLabel, ...choices);
        if (!choices.length) picker.append(make("span", "No active scholars with linked accounts."));
        syncSelection();
    }
    allScholars.addEventListener("change", () => {
        for (const input of picker.querySelectorAll('input[name="recipient"]')) input.checked = allScholars.checked;
        syncSelection();
    });
    get("assignment-deadline").addEventListener("focus", (event) => { event.target.min = dateKey(); });
    bindForm("assignment-editor", "assignments", async (form, actor) => {
        const selected = [...picker.querySelectorAll('input[name="recipient"]:checked')].map((input) => input.value);
        if (!selected.length) throw new Error("Select at least one scholar.");
        const args = {
            p_title: requiredText(get("assignment-title").value, "an assignment title"),
            p_instructions: requiredText(get("assignment-instructions").value, "assignment instructions"),
            p_due_on: validateDate(get("assignment-deadline").value, dateKey(), "due date"),
            p_scholar_ids: selected
        };
        feedback("assignments", "Publishing assignment…");
        await rpc("create_assignment", args);
        if (actor !== facultyId) return;
        form.reset();
        syncSelection();
        form.closest("details").open = false;
        feedback("assignments", "Assignment published for " + selected.length + " scholar(s).");
        await refresh();
    });

    function renderAssignments() {
        const key = (entry) => entry.assignment_id + "/" + entry.scholar_id;
        const submissions = new Map(state.submissions.map((entry) => [key(entry), entry]));
        const assignments = new Map(state.assignments.map((assignment) => [assignment.id, assignment]));
        const allocated = state.recipients.filter((entry) => assignments.has(entry.assignment_id))
            .sort((first, second) => assignments.get(second.assignment_id).due_on.localeCompare(assignments.get(first.assignment_id).due_on));
        const awaiting = state.submissions.filter((entry) => !entry.checked_at).length;
        stat("assignments").querySelector("strong").textContent = awaiting;
        table("assignments", allocated, (entry) => {
            const assignment = assignments.get(entry.assignment_id);
            const submission = submissions.get(key(entry));
            const name = scholarName(entry.scholar_id);
            const due = "Due " + formatDate(assignment.due_on);
            if (!submission) {
                return row(assignment.title, due, name, status("Not submitted", "pending"), "Awaiting submission", "—");
            }
            const checked = Boolean(submission.checked_at);
            const download = action("Download file", () => run(download, "assignments", async (actor) => {
                const blob = await Portal.fetchFile("submission", submission.object_path);
                if (actor !== facultyId) return;
                const ext = Portal.extension(submission.original_name);
                Portal.saveBlob(blob, name + "- " + assignment.title + "." + ext);
            }));
            const review = action(checked ? "Mark unchecked" : "Mark checked", () => run(review, "assignments", async (actor) => {
                await rpc("review_submission", {
                    p_assignment_id: entry.assignment_id, p_scholar_id: entry.scholar_id,
                    p_revision: submission.revision, p_checked: !checked
                });
                if (actor !== facultyId) return;
                feedback("assignments", "Review status updated.");
                await refresh();
            }), !checked);
            return row(assignment.title, due, name, status("Submitted", "success"),
                status(checked ? "Checked" : "Unchecked", checked ? "success" : "neutral"), actions(download, review));
        });
    }

    let materialStage = null;
    const materialFile = get("material-file");
    materialFile.disabled = false;
    materialFile.addEventListener("change", () => { materialStage = null; });
    bindForm("material-editor", "materials", async (form, actor) => {
        const title = requiredText(get("material-title").value, "a material title");
        const file = materialFile.files[0];
        if (materialStage?.file !== file || !materialStage) {
            materialStage = { file, upload: Portal.stageFile("material", actor, file) };
        }
        const staged = materialStage.upload;
        feedback("materials", "Uploading and publishing…");
        materialFile.disabled = true;
        try {
            await staged.upload();
            if (actor !== facultyId) return;
            await rpc("publish_material", { p_title: title, p_object_path: staged.path, p_original_name: file.name });
            if (actor !== facultyId) return;
            form.reset();
            materialStage = null;
            form.closest("details").open = false;
            feedback("materials", "Material published.");
            await refresh();
        } finally {
            materialFile.disabled = false;
        }
    });

    function renderMaterials() {
        const files = state.materials.filter((file) => matchesFilter(file.title, dateKey(new Date(file.published_at)), filters.materials));
        PortalMaterials.render(files, "No matching files.");
    }

    function bindFilters(section, values, render) {
        const form = bindForm(section + "-filters", section, () => {
            const next = values();
            if (next.from && next.to && next.from > next.to) throw new Error("The end date must be on or after the start date.");
            filters[section] = next;
            get(section).querySelector(".faculty-scroll").scrollTop = 0;
            render();
        });
        form.querySelector('[type="reset"]').disabled = false;
        form.addEventListener("reset", () => {
            filters[section] = {};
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

    const temporaryPassword = get("new-scholar-password");
    const passwordToggle = get("scholar-password-toggle");

    function setPasswordVisibility(visible) {
        temporaryPassword.type = visible ? "text" : "password";
        passwordToggle.textContent = visible ? "Hide password" : "Show password";
        passwordToggle.setAttribute("aria-pressed", String(visible));
    }
    passwordToggle.addEventListener("click", () => setPasswordVisibility(temporaryPassword.type === "password"));

    const createPanel = get("scholar-create-panel");
    const createForm = bindForm("scholar-create", "scholars", async (form, actor) => {
        const name = requiredText(get("new-scholar-name").value, "a scholar name");
        const scholarCode = requiredText(get("new-scholar-code").value, "a scholar ID");
        const email = get("new-scholar-email").value.trim().toLowerCase();
        const password = temporaryPassword.value;
        temporaryPassword.value = "";
        setPasswordVisibility(false);

        const client = LabAuth.client;
        feedback("scholars", "Creating scholar account…");
        const { data, error } = await client.auth.getSession();
        if (actor !== facultyId) return;
        if (error || data.session?.user.id !== actor) throw new Error("Sign in again before creating an account.");

        const response = await client.functions.invoke("create-scholar", {
            body: { name, scholarCode, email, password },
            headers: { Authorization: "Bearer " + data.session.access_token }
        });
        if (actor !== facultyId) return;
        if (response.error) {
            const http = response.error.context;
            if (http?.status === 401) throw new Error("Sign in again before creating an account.");
            if (http?.status === 404) throw new Error("Scholar account creation is unavailable. Contact the lab administrator.");
            let problem;
            if (typeof http?.json === "function") problem = await http.json().catch(() => null);
            const explanation = typeof problem?.message === "string" && problem.message.length < 240
                ? problem.message : "Account creation could not be confirmed. Check with the lab administrator before retrying.";
            const reference = typeof problem?.reference === "string" && /^[0-9a-f-]{36}$/.test(problem.reference)
                ? " Reference: " + problem.reference : "";
            throw new Error(explanation + reference);
        }
        if (response.data?.status !== "created" || response.data.scholarCode !== scholarCode) {
            throw new Error("Account creation could not be confirmed. Check with the lab administrator before retrying.");
        }

        form.reset();
        createPanel.open = false;
        feedback("scholars", "Account created for " + name + " · " + email + " · Scholar ID " + scholarCode + ".");
        await refresh();
    });
    createPanel.addEventListener("toggle", () => {
        if (!createPanel.open) {
            temporaryPassword.value = "";
            setPasswordVisibility(false);
        }
    });

    let editingScholar = null;
    const profilePanel = get("scholar-edit-panel");
    const profile = bindForm("scholar-editor", "scholars", async (form, actor) => {
        if (!editingScholar) return;
        const record = {
            display_name: requiredText(get("profile-name").value, "a scholar name"),
            scholar_code: requiredText(get("profile-code").value, "a scholar ID"),
            active: get("profile-active").checked
        };
        const updated = await Portal.result(Portal.from("scholars").update(record).eq("id", editingScholar).select("id"));
        if (!updated.length) throw new Error("This scholar profile could not be updated.");
        if (actor !== facultyId) return;
        resetProfile();
        feedback("scholars", "Scholar profile updated.");
        await refresh();
    });
    profile.append(action("Cancel edit", () => resetProfile()));

    function resetProfile() {
        editingScholar = null;
        profile.reset();
        profilePanel.open = false;
        profilePanel.hidden = true;
    }

    function renderProfiles() {
        table("scholars", state.scholars, (scholar) => row(scholar.display_name, "", scholar.scholar_code,
            !scholar.auth_user_id ? "Account unlinked" : scholar.active ? "Active" : "Inactive",
            action("Edit", () => {
                editingScholar = scholar.id;
                get("profile-name").value = scholar.display_name;
                get("profile-code").value = scholar.scholar_code;
                get("profile-active").checked = scholar.active;
                profilePanel.hidden = false;
                profilePanel.open = true;
                get("profile-name").focus();
            })));
    }

    refresh = Portal.start("faculty", async (identity, current) => {
        const [scholars, loans, items, assignments, recipients, submissions, materials] = await Promise.all([
            rows("scholars", "id,display_name,scholar_code,active,auth_user_id", ["display_name", "id"]),
            rows("loans", "id,equipment_id,equipment_name,scholar_id,status,requested_at,expected_return_on,issued_at,returned_at", ["requested_at", "id"]),
            Portal.catalog(),
            rows("assignments", "id,title,due_on", ["id"]),
            rows("assignment_recipients", "assignment_id,scholar_id", ["assignment_id", "scholar_id"]),
            rows("assignment_submissions", "assignment_id,scholar_id,revision,object_path,original_name,checked_at", ["assignment_id", "scholar_id"]),
            Portal.materials()
        ]);
        if (!current()) return;
        facultyId = identity.profile_id;
        const snapshot = JSON.stringify([scholars, loans, items, assignments, recipients, submissions, materials]);
        if (snapshot !== lastSnapshot) {
            state = { scholars, loans: loans.reverse(), items, assignments, recipients, submissions, materials };
            names = new Map(scholars.map((scholar) => [scholar.id, scholar.display_name]));
            renderLending();
            renderRecipients();
            renderAssignments();
            renderMaterials();
            renderProfiles();
            lastSnapshot = snapshot;
            if (loadedDate === attendanceDate.value) renderAttendance();
        }
        await loadAttendance();
    }, () => {
        facultyId = null;
        lastSnapshot = null;
        dialog.close();
        confirmAction = null;
        dialogForm.reset();
        state = empty();
        names.clear();
        loadedDate = null;
        recorded.clear();
        drafts.clear();
        attendanceRequest += 1;
        resetItem();
        resetProfile();
        createForm.reset();
        createPanel.open = false;
        setPasswordVisibility(false);
        get("assignment-editor").reset();
        get("material-editor").reset();
        materialStage = null;
        for (const section of ["history", "requests", "materials"]) {
            get(section + "-filters").reset();
            filters[section] = {};
        }
        for (const section of ["history", "requests", "materials", "attendance", "inventory", "assignments", "scholars"]) {
            feedback(section, "");
        }
        renderLending();
        renderAttendance();
        renderRecipients();
        renderAssignments();
        renderProfiles();
        PortalMaterials.clear();
    });
})();
