
/* =========================================
   1. MOBILE NAVIGATION MENU
========================================= */

function toggleMenu() {

    const menu = document.querySelector(".nav-links");
    const button = document.querySelector(".menu-toggle");

    if (!menu || !button) return;

    menu.classList.toggle("active");

    const isOpen = menu.classList.contains("active");

    button.setAttribute("aria-expanded", String(isOpen));

    button.setAttribute(
        "aria-label",
        isOpen ? "Close navigation menu" : "Open navigation menu"
    );
}


/* =========================================
   2. CLOSE MOBILE MENU
========================================= */

function closeMenu() {

    const menu = document.querySelector(".nav-links");
    const button = document.querySelector(".menu-toggle");

    if (menu) {
        menu.classList.remove("active");
    }

    if (button) {
        button.setAttribute("aria-expanded", "false");
        button.setAttribute(
            "aria-label",
            "Open navigation menu"
        );
    }
}


/* =========================================
   3. LOAD COMMON HEADER
========================================= */

async function loadHeader() {

    const headerContainer =
        document.getElementById("common-header");

    if (!headerContainer) return;

    try {

        const response = await fetch("./header.html");

        if (!response.ok) {
            throw new Error("Unable to load header.html");
        }

        headerContainer.innerHTML = await response.text();

        console.log("Common header loaded successfully.");

    } catch (error) {

        console.error("Header loading error:", error);

        headerContainer.textContent =
            "Navigation is temporarily unavailable.";

    }
}


/* =========================================
   4. VISITOR COUNTER
========================================= */

function initializeVisitorCounter() {

    const visitorCountElement =
        document.getElementById("visitor-count");

    if (!visitorCountElement) return;

    try {

        let visitors = Number(
            localStorage.getItem("visitorCount")
        ) || 0;

        visitors += 1;

        localStorage.setItem(
            "visitorCount",
            String(visitors)
        );

        visitorCountElement.textContent = visitors;

    } catch (error) {

        console.error("Visitor counter error:", error);

        visitorCountElement.textContent = "Unavailable";

    }
}


/* =========================================
   5. PROJECT TABS
========================================= */

function showProjects(projectType, clickedButton) {

    const selectedProject =
        document.getElementById(projectType);

    if (!selectedProject) return;

    document.querySelectorAll(".project-content")
        .forEach(section => {

            section.classList.remove("active");

        });

    document.querySelectorAll(".project-tab")
        .forEach(button => {

            button.classList.remove("active");

        });

    selectedProject.classList.add("active");

    if (clickedButton) {
        clickedButton.classList.add("active");
    }
}


/* =========================================
   6. AGRICULTURE NEWS
========================================= */

async function loadAgricultureNews() {

    const newsContainer =
        document.getElementById("agriculture-news");

    if (!newsContainer) return;

    try {

        const response = await fetch("./news.json");

        if (!response.ok) {
            throw new Error("Unable to load news.json");
        }

        const data = await response.json();

        const articles = Array.isArray(data.articles)
            ? data.articles
            : [];

        newsContainer.replaceChildren();

        if (articles.length === 0) {

            newsContainer.textContent =
                "No agriculture news is available right now.";

            return;
        }

        articles.forEach(article => {

            const card = document.createElement("article");
            card.className = "news-card";

            const content = document.createElement("div");
            content.className = "news-content";

            const heading = document.createElement("h3");
            heading.textContent =
                article.title || "Agriculture News";

            const description = document.createElement("p");

            description.textContent =
                article.summary ||
                "Read the full article from the original publisher.";

            const readMore = document.createElement("a");

            readMore.textContent = "Read More →";

            try {

                const articleURL = new URL(article.link);

                if (
                    articleURL.protocol === "https:" ||
                    articleURL.protocol === "http:"
                ) {
                    readMore.href = articleURL.href;
                }

            } catch {
                readMore.removeAttribute("href");
            }

            readMore.target = "_blank";
            readMore.rel = "noopener noreferrer";

            const date = document.createElement("div");

            date.className = "news-date";

            date.textContent =
                article.published || "Latest News";

            content.append(
                date,
                heading,
                description,
                readMore
            );

            card.appendChild(content);

            newsContainer.appendChild(card);

        });

    } catch (error) {

        console.error("Agriculture news error:", error);

        newsContainer.textContent =
            "Agriculture news is temporarily unavailable. Please try again later.";

    }
}


/* =========================================
   7. WEBSITE WATERMARK
========================================= */

function initializeWatermark() {

    const watermarkArea =
        document.querySelector(".watermark-area");

    const watermarkBackground =
        document.querySelector(".watermark-bg");

    const homeSection =
        document.querySelector("#home");

    const visitorCounterSection =
        document.querySelector(".visitor-counter");

    if (
        !watermarkArea ||
        !watermarkBackground ||
        !homeSection ||
        !visitorCounterSection
    ) {
        return;
    }

    function updateWatermark() {

        const areaTop =
            watermarkArea.getBoundingClientRect().top;

        const areaBottom =
            visitorCounterSection.getBoundingClientRect().top;

        const watermarkVisible =
            areaTop < window.innerHeight &&
            areaBottom > 0;

        watermarkBackground.classList.toggle(
            "watermark-visible",
            watermarkVisible
        );
    }

    window.addEventListener(
        "scroll",
        updateWatermark
    );

    window.addEventListener(
        "resize",
        updateWatermark
    );

    updateWatermark();
}


/* =========================================
   8. INTERNSHIP APPLICATION FORM
========================================= */

function initializeInternshipButtons() {

    document.querySelectorAll(".apply-btn")
        .forEach(button => {

            button.addEventListener("click", function () {

                const formSection =
                    document.getElementById(
                        "applicationFormSection"
                    );

                const internshipType =
                    document.getElementById(
                        "internshipType"
                    );

                if (!formSection || !internshipType) return;

                formSection.classList.add("active");

                internshipType.value =
                    this.dataset.type || "";

                formSection.scrollIntoView({
                    behavior: "smooth",
                    block: "start"
                });

            });

        });
}


/* =========================================
   9. SUBMIT APPLICATION TO GOOGLE SHEETS
========================================= */

function initializeInternshipForm() {

    const form =
        document.getElementById("internshipForm");

    const message =
        document.getElementById("applicationMessage");

    if (!form || !message) return;

    form.addEventListener("submit", async function (event) {

        event.preventDefault();

        const submitButton = form.querySelector(
            'button[type="submit"], input[type="submit"]'
        );

        function setButtonText(text) {

            if (!submitButton) return;

            if (submitButton.tagName === "INPUT") {
                submitButton.value = text;
            } else {
                submitButton.textContent = text;
            }
        }

        if (submitButton) {

            submitButton.disabled = true;

            setButtonText("Submitting...");
        }

        message.textContent =
            "Submitting your application...";

        function getFieldValue(id) {

            const field = document.getElementById(id);

            return field ? field.value : "";
        }

        const formData = {

            studentName:
                getFieldValue("studentName"),

            studentEmail:
                getFieldValue("studentEmail"),

            studentPhone:
                getFieldValue("studentPhone"),

            institution:
                getFieldValue("institution"),

            degree:
                getFieldValue("degree"),

            internshipType:
                getFieldValue("internshipType"),

            researchArea:
                getFieldValue("researchArea"),

            duration:
                getFieldValue("duration"),

            startDate:
                getFieldValue("startDate"),

            studentMessage:
                getFieldValue("studentMessage")
        };

        try {

            const response = await fetch(
                "https://script.google.com/macros/s/AKfycbyRlPPBw8WrJ9ablMHghjS39duapPn8aXvBD9w7dXInpsO0sqDuze2HcXEuTsk-e5kq/exec",
                {
                    method: "POST",
                    body: JSON.stringify(formData)
                }
            );

            if (!response.ok) {

                throw new Error(
                    "Application submission failed"
                );
            }

            message.textContent =
                "Your application has been sent. Please wait for confirmation.";

            form.reset();

        } catch (error) {

            console.error(
                "Application submission error:",
                error
            );

            message.textContent =
                "Unable to submit your application. Please try again.";

        } finally {

            if (submitButton) {

                submitButton.disabled = false;

                setButtonText("Submit Application");
            }
        }

    });
}


/* =========================================
   10. ACTIVE NAVIGATION LINK
========================================= */

function initializeNavigation() {

    const currentPage =
        window.location.pathname.split("/").pop()
        || "index.html";

    document.querySelectorAll(".nav-links a")
        .forEach(link => {

            link.classList.remove("active");

            const linkURL = new URL(
                link.href,
                window.location.href
            );

            const linkPage =
                linkURL.pathname.split("/").pop()
                || "index.html";

            if (
                linkPage === currentPage &&
                linkURL.hash === window.location.hash
            ) {
                link.classList.add("active");
            }

        });
}


/* =========================================
   11. NAVIGATION CLICK HANDLER
========================================= */

document.addEventListener("click", function (event) {

    if (event.target.closest(".nav-links a")) {

        closeMenu();

    }
});


/* =========================================
   12. INITIALIZE WEBSITE
========================================= */

async function initializeWebsite() {

    // Load common header first

    await loadHeader();

    // Initialize navigation

    initializeNavigation();

    // Initialize existing website features

    initializeVisitorCounter();

    initializeWatermark();

    initializeInternshipButtons();

    initializeInternshipForm();

    loadAgricultureNews();

    window.addEventListener(
        "hashchange",
        initializeNavigation
    );

    console.log("ARM's website initialized successfully.");
}


if (document.readyState === "loading") {

    document.addEventListener(
        "DOMContentLoaded",
        initializeWebsite
    );

} else {

    initializeWebsite();

}
