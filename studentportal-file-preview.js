"use strict";

(() => {
    const xmlByteLimit = 2 * 1024 * 1024;
    const directoryByteLimit = 4 * 1024 * 1024;
    const previewTextLimit = 24000;
    const previewLineLimit = 240;
    const decoder = new TextDecoder();

    async function readZipDirectory(file) {
        // A ZIP end record is followed by a comment of at most 65535 bytes.
        const tail = new DataView(await file.slice(Math.max(0, file.size - 65557)).arrayBuffer());
        let end = tail.byteLength - 22;
        while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50
            || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end -= 1;
        if (end < 0 || tail.getUint32(end + 4, true) !== 0) throw new Error("Unsupported Office archive.");

        const size = tail.getUint32(end + 12, true);
        const start = tail.getUint32(end + 16, true);
        const count = tail.getUint16(end + 10, true);
        if (size > directoryByteLimit || start + size > file.size) throw new Error("Office archive is too large to preview.");

        const directory = new DataView(await file.slice(start, start + size).arrayBuffer());
        const entries = new Map();
        let offset = 0;
        for (let index = 0; index < count; index += 1) {
            if (offset + 46 > size || directory.getUint32(offset, true) !== 0x02014b50) throw new Error("Invalid Office archive.");
            const nameLength = directory.getUint16(offset + 28, true);
            const next = offset + 46 + nameLength + directory.getUint16(offset + 30, true) + directory.getUint16(offset + 32, true);
            if (next > size) throw new Error("Invalid Office archive entry.");
            const name = decoder.decode(new Uint8Array(directory.buffer, offset + 46, nameLength));
            entries.set(name, {
                encrypted: Boolean(directory.getUint16(offset + 8, true) & 1),
                method: directory.getUint16(offset + 10, true),
                compressedSize: directory.getUint32(offset + 20, true),
                size: directory.getUint32(offset + 24, true),
                start: directory.getUint32(offset + 42, true)
            });
            offset = next;
        }
        return entries;
    }

    async function readOfficeXml(file, entry) {
        if (!entry || entry.encrypted || entry.size > xmlByteLimit || entry.compressedSize > xmlByteLimit) {
            throw new Error("Office content is unavailable for preview.");
        }

        const header = new DataView(await file.slice(entry.start, entry.start + 30).arrayBuffer());
        if (header.byteLength !== 30 || header.getUint32(0, true) !== 0x04034b50) throw new Error("Invalid Office entry header.");
        const offset = entry.start + 30 + header.getUint16(26, true) + header.getUint16(28, true);
        if (offset + entry.compressedSize > file.size) throw new Error("Invalid Office content.");
        const payload = file.slice(offset, offset + entry.compressedSize);
        let text;
        if (entry.method === 0 && entry.compressedSize === entry.size) {
            text = decoder.decode(await payload.arrayBuffer());
        } else if (entry.method === 8 && typeof DecompressionStream === "function") {
            const reader = payload.stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
            const bytes = new Uint8Array(entry.size);
            let filled = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (filled + value.length > bytes.length) {
                        await reader.cancel();
                        throw new Error("Office entry exceeds declared size.");
                    }
                    bytes.set(value, filled);
                    filled += value.length;
                }
            } finally {
                reader.releaseLock();
            }
            if (filled !== bytes.length) throw new Error("Incomplete Office content.");
            text = decoder.decode(bytes);
        } else {
            throw new Error("Office compression is unsupported by this browser.");
        }

        if (/<!doctype/i.test(text)) throw new Error("Office XML is unsupported.");
        const xml = new DOMParser().parseFromString(text, "application/xml");
        if (xml.getElementsByTagNameNS("*", "parsererror").length) throw new Error("Invalid Office XML.");
        return xml;
    }

    function extractText(xml, budget) {
        const lines = [];
        for (const paragraph of xml.getElementsByTagNameNS("*", "p")) {
            const text = Array.from(paragraph.getElementsByTagNameNS("*", "t"), (node) => node.textContent).join("").trim();
            if (!text) continue;
            if (budget.remaining === 0 || budget.lines === 0) {
                budget.truncated = true;
                break;
            }
            lines.push(text.slice(0, budget.remaining));
            budget.truncated ||= text.length > budget.remaining;
            budget.remaining = Math.max(0, budget.remaining - text.length);
            budget.lines -= 1;
        }
        return lines;
    }

    async function slideNames(file, entries) {
        const presentation = await readOfficeXml(file, entries.get("ppt/presentation.xml"));
        const relationships = await readOfficeXml(file, entries.get("ppt/_rels/presentation.xml.rels"));
        const slides = new Map();
        for (const entry of relationships.getElementsByTagNameNS("*", "Relationship")) {
            if (!entry.getAttribute("Type")?.endsWith("/slide") || entry.getAttribute("TargetMode") === "External") continue;
            const target = entry.getAttribute("Target") || "";
            const name = target.startsWith("/") ? target.slice(1) : "ppt/" + target;
            if (entries.has(name)) slides.set(entry.getAttribute("Id"), name);
        }

        const ordered = [];
        for (const slide of presentation.getElementsByTagNameNS("*", "sldId")) {
            // The relationship id is namespaced. The numeric slide id is not.
            const relationship = Array.from(slide.attributes).find((attribute) => attribute.localName === "id" && attribute.namespaceURI);
            const name = slides.get(relationship?.value);
            if (name) ordered.push(name);
        }
        return ordered;
    }

    async function readOfficePreview(file, extension) {
        const entries = await readZipDirectory(file);
        const budget = { remaining: previewTextLimit, lines: previewLineLimit, truncated: false };
        if (extension === "docx") {
            const document = await readOfficeXml(file, entries.get("word/document.xml"));
            return { sections: [{ lines: extractText(document, budget) }], truncated: budget.truncated };
        }

        const slides = await slideNames(file, entries);
        const sections = [];
        for (const name of slides.slice(0, 20)) {
            if (budget.remaining === 0 || budget.lines === 0) break;
            const slide = await readOfficeXml(file, entries.get(name));
            sections.push({ title: "Slide " + (sections.length + 1), lines: extractText(slide, budget) });
        }
        return { sections, truncated: budget.truncated || sections.length < slides.length };
    }

    function createPdfPreview(view) {
        const pages = view.querySelector(".pdf-pages");
        const indicator = view.querySelector("[data-pdf-page]");
        const previous = view.querySelector('[data-pdf-control="prev"]');
        const next = view.querySelector('[data-pdf-control="next"]');
        const zoomOut = view.querySelector('[data-pdf-control="less"]');
        const zoomIn = view.querySelector('[data-pdf-control="more"]');
        const assets = new URL("./vendor/pdfjs/", document.baseURI);
        let pdfModule;
        let loadingTask;
        let renderingTask;
        let pdf;
        let pageNumber = 1;
        let zoom = 1;
        let version = 0;

        function updateToolbar() {
            previous.disabled = !pdf || pageNumber <= 1;
            next.disabled = !pdf || pageNumber >= pdf.numPages;
            zoomOut.disabled = !pdf || zoom <= 0.5;
            zoomIn.disabled = !pdf || zoom >= 2;
            indicator.textContent = pdf ? pageNumber + " of " + pdf.numPages : "";
        }

        function clear() {
            version += 1;
            renderingTask?.cancel();
            if (loadingTask) loadingTask.destroy().catch(() => {});
            loadingTask = null;
            renderingTask = null;
            pdf = null;
            pageNumber = 1;
            zoom = 1;
            pages.replaceChildren();
            view.hidden = true;
            updateToolbar();
        }

        async function renderPage() {
            const current = ++version;
            renderingTask?.cancel();
            let page;
            try {
                page = await pdf.getPage(pageNumber);
            } catch (error) {
                if (current !== version) return;
                throw error;
            }
            if (current !== version) return;
            const natural = page.getViewport({ scale: 1 });
            const scale = Math.min(1.25, Math.max(100, pages.clientWidth - 36) / natural.width) * zoom;
            const viewport = page.getViewport({ scale });
            const rasterScale = Math.min(window.devicePixelRatio || 1, 2,
                Math.sqrt(8_000_000 / (viewport.width * viewport.height)),
                4096 / Math.max(viewport.width, viewport.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.floor(viewport.width * rasterScale));
            canvas.height = Math.max(1, Math.floor(viewport.height * rasterScale));
            canvas.style.width = viewport.width + "px";
            canvas.style.height = viewport.height + "px";
            canvas.setAttribute("role", "img");
            canvas.setAttribute("aria-label", "PDF page " + pageNumber + " of " + pdf.numPages);
            renderingTask = page.render({
                canvas, viewport, transform: [rasterScale, 0, 0, rasterScale, 0, 0]
            });
            try {
                await renderingTask.promise;
            } catch (error) {
                if (current !== version) return;
                throw error;
            }
            if (current !== version) return;
            renderingTask = null;
            pages.replaceChildren(canvas);
            pages.scrollTop = 0;
            pages.scrollLeft = 0;
        }

        function redraw() {
            updateToolbar();
            renderPage().catch(() => {
                pages.replaceChildren("This page could not be displayed. Open the original PDF to view it.");
            });
        }

        previous.addEventListener("click", () => { pageNumber -= 1; redraw(); });
        next.addEventListener("click", () => { pageNumber += 1; redraw(); });
        zoomOut.addEventListener("click", () => { zoom = Math.max(0.5, zoom - 0.25); redraw(); });
        zoomIn.addEventListener("click", () => { zoom = Math.min(2, zoom + 0.25); redraw(); });

        async function open(file) {
            const current = version;
            pdfModule ??= import(new URL("pdf.min.mjs", assets));
            const library = await pdfModule;
            const data = new Uint8Array(await file.arrayBuffer());
            if (current !== version) return;
            library.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", assets).href;
            loadingTask = library.getDocument({
                data,
                cMapUrl: new URL("cmaps/", assets).href,
                cMapPacked: true,
                standardFontDataUrl: new URL("standard_fonts/", assets).href,
                wasmUrl: new URL("wasm/", assets).href,
                iccUrl: new URL("iccs/", assets).href,
                isEvalSupported: false
            });
            const loaded = await loadingTask.promise;
            if (current !== version) return;
            pdf = loaded;
            view.hidden = false;
            await renderPage();
            if (pdf === loaded) updateToolbar();
        }

        return { clear, open };
    }

    globalThis.readOfficePreview = readOfficePreview;
    globalThis.createPdfPreview = createPdfPreview;
})();
