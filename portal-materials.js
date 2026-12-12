"use strict";

const PortalMaterials = (() => {
    const list = document.querySelector("#materials .material-list");
    const feedback = Portal.get("materials-feedback");
    const dialog = document.createElement("dialog");
    dialog.id = "material-preview-dialog";
    dialog.setAttribute("aria-labelledby", "material-preview-title");
    // Static controls. Filenames and document text are appended as text.
    dialog.innerHTML = `
        <h2 id="material-preview-title"></h2>
        <p class="feedback" role="status"></p>
        <section class="pdf-preview" aria-label="PDF preview" hidden>
            <div class="pdf-preview-toolbar" role="group" aria-label="PDF controls">
                <button data-pdf-control="prev" type="button">Previous</button>
                <span data-pdf-page role="status"></span>
                <button data-pdf-control="next" type="button">Next</button>
                <button data-pdf-control="less" type="button" aria-label="Zoom out">−</button>
                <button data-pdf-control="more" type="button" aria-label="Zoom in">+</button>
            </div>
            <div class="submission-preview-pane pdf-pages" tabindex="0" role="region" aria-label="PDF page"></div>
        </section>
        <div class="submission-preview-pane office-preview" role="region" aria-label="Document text preview" tabindex="0" hidden></div>
        <div class="assignment-actions">
            <button class="button-outline" type="button" data-download disabled>Download</button>
            <button class="button-outline" type="button" data-close autofocus>Close</button>
        </div>`;
    document.body.append(dialog);
    const pdf = createPdfPreview(dialog.querySelector(".pdf-preview"));
    const office = dialog.querySelector(".office-preview");
    const note = dialog.querySelector(".feedback");
    const download = dialog.querySelector("[data-download]");
    let selection = 0;

    function resetPreview() {
        selection += 1;
        pdf.clear();
        office.hidden = true;
        office.replaceChildren();
        dialog.querySelector("h2").textContent = "";
        note.textContent = "";
        note.dataset.error = "false";
        download.onclick = null;
        download.disabled = true;
    }

    dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => { if (!dialog.open) resetPreview(); });

    async function preview(file) {
        resetPreview();
        const request = selection;
        const current = () => request === selection && dialog.open;
        const ext = Portal.extension(file.original_name);
        dialog.querySelector("h2").textContent = file.title;
        note.textContent = "Loading document…";
        dialog.showModal();
        try {
            const blob = await Portal.fetchFile("material", file.object_path);
            if (!current()) return;
            download.onclick = () => Portal.saveBlob(blob, file.original_name);
            download.disabled = false;
            if (ext === "pdf") {
                await pdf.open(blob);
                if (current()) note.textContent = "";
            } else if (ext === "docx" || ext === "pptx") {
                const { sections, truncated } = await readOfficePreview(blob, ext);
                if (!current()) return;
                for (const { title, lines } of sections) {
                    const section = node("section");
                    if (title) section.append(node("h3", title));
                    for (const line of lines) section.append(node("p", line));
                    office.append(section);
                }
                office.hidden = !sections.some(({ lines }) => lines.length);
                note.textContent = office.hidden ? "No text available. Download the original to view it."
                    : truncated ? "Partial text preview. Download the original for the full document."
                    : "Text preview. Download the original for the full formatting.";
            } else {
                note.textContent = "Download this document to open it in Word or PowerPoint.";
            }
        } catch (error) {
            if (!current()) return;
            pdf.clear();
            note.textContent = download.disabled ? error.message : "Preview unavailable. Download the original to view it.";
            note.dataset.error = "true";
        }
    }

    function node(tag, text = "", className = "") {
        const element = document.createElement(tag);
        element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function button(label, action) {
        const control = node("button", label, "button-outline");
        control.type = "button";
        control.addEventListener("click", async () => {
            const version = selection;
            control.disabled = true;
            try {
                await action();
            } catch (error) {
                if (version === selection) {
                    feedback.textContent = error.message;
                    feedback.dataset.error = "true";
                }
            } finally {
                control.disabled = false;
            }
        });
        return control;
    }

    function render(files, empty) {
        list.replaceChildren(...(files.length ? [...files].reverse().map((file) => {
            const entry = node("li");
            const details = node("div", "", "material-name");
            details.append(node("strong", file.title), node("small", "Published " + Portal.formatDate(file.published_at)));
            const controls = node("div", "", "row-actions");
            controls.append(button("Preview", () => preview(file)), button("Download", async () => {
                const version = selection;
                const blob = await Portal.fetchFile("material", file.object_path);
                if (version === selection) Portal.saveBlob(blob, file.original_name);
            }));
            entry.append(node("span", Portal.extension(file.original_name).toUpperCase(), "file-type"), details, controls);
            return entry;
        }) : [node("li", empty)]));
    }

    function clear() {
        dialog.close();
        resetPreview();
        list.replaceChildren();
        feedback.textContent = "";
    }

    return { render, clear };
})();
