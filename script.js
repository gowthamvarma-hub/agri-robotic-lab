

function toggleMenu() {
    const menu = document.querySelector(".nav-links");
    const button = document.querySelector(".menu-toggle");

    menu.classList.toggle("active");

    const isOpen = menu.classList.contains("active");

    button.setAttribute("aria-expanded", isOpen);
    button.setAttribute(
        "aria-label",
        isOpen ? "Close navigation menu" : "Open navigation menu"
    );
}


// Close menu after clicking a navigation link

document.querySelectorAll(".nav-links a").forEach(link => {
    link.addEventListener("click", () => {

        const menu = document.querySelector(".nav-links");
        const button = document.querySelector(".menu-toggle");

        menu.classList.remove("active");

        if (button) {
            button.setAttribute("aria-expanded", "false");
            button.setAttribute(
                "aria-label",
                "Open navigation menu"
            );
        }

    });
});


let visitors = localStorage.getItem("visitorCount");

if (visitors === null) {
    visitors = 1;
} else {
    visitors = Number(visitors) + 1;
}

localStorage.setItem("visitorCount", visitors);

document.getElementById("visitor-count").textContent = visitors;

function showProjects(projectType, clickedButton) {
    document.querySelectorAll('.project-content').forEach(section => {
        section.classList.remove('active');
    });

    document.querySelectorAll('.project-tab').forEach(button => {
        button.classList.remove('active');
    });

    document.getElementById(projectType).classList.add('active');

    clickedButton.classList.add('active');
}

async function loadAgricultureNews() {
    const newsContainer = document.getElementById("agriculture-news");
    if (!newsContainer) return;

    try {
        const response = await fetch("./news.json");

        if (!response.ok) {
            throw new Error("Unable to load news.json");
        }

        const data = await response.json();
        const articles = data.articles || [];

        newsContainer.replaceChildren();

        if (articles.length === 0) {
            newsContainer.textContent = "No agriculture news is available right now.";
            return;
        }

        articles.forEach(article => {
            const card = document.createElement("article");
            card.className = "news-card";

            const content = document.createElement("div");
            content.className = "news-content";

            const heading = document.createElement("h3");
            heading.textContent = article.title;

            const description = document.createElement("p");
            description.textContent = article.summary || "Read the full article from the original publisher.";

            const readMore = document.createElement("a");
            readMore.textContent = "Read More →";
            readMore.href = article.link;
            readMore.target = "_blank";
            readMore.rel = "noopener noreferrer";

            const date = document.createElement("div");
            date.className = "news-date";
            date.textContent = article.published || "Latest News";

            content.append(date, heading, description, readMore);
            card.appendChild(content);
            newsContainer.appendChild(card);
        });

    } catch (error) {
        console.error("Agriculture news error:", error);
        newsContainer.textContent =
            "Agriculture news is temporarily unavailable. Please try again later.";
    }
}

loadAgricultureNews();

/* Show watermark only between Home and Visitor Counter */

const watermarkArea = document.querySelector(".watermark-area");
const watermarkBackground = document.querySelector(".watermark-bg");
const homeSection = document.querySelector("#home");
const visitorCounter = document.querySelector(".visitor-counter");

if (
    watermarkArea &&
    watermarkBackground &&
    homeSection &&
    visitorCounter
) {
    function updateWatermark() {
        const areaTop = watermarkArea.getBoundingClientRect().top;
        const areaBottom = visitorCounter.getBoundingClientRect().top;

        const watermarkVisible =
            areaTop < window.innerHeight &&
            areaBottom > 0;

        watermarkBackground.classList.toggle(
            "watermark-visible",
            watermarkVisible
        );
    }

    window.addEventListener("scroll", updateWatermark);
    window.addEventListener("resize", updateWatermark);

    updateWatermark();
}

/* =====================================
   AGRM INTERNSHIP APPLICATION
====================================== */

// 1. Open the application form
document.querySelectorAll(".apply-btn").forEach(button => {
    button.addEventListener("click", function () {
        const formSection = document.getElementById("applicationFormSection");
        const internshipType = document.getElementById("internshipType");

        if (!formSection || !internshipType) return;

        formSection.classList.add("active");
        internshipType.value = this.dataset.type;

        formSection.scrollIntoView({
            behavior: "smooth",
            block: "start"
        });
    });
});


// 2. Submit applications to Google Sheets
document.addEventListener("DOMContentLoaded", function () {

    const form = document.getElementById("internshipForm");
    const message = document.getElementById("applicationMessage");

    if (!form || !message) return;

    form.addEventListener("submit", async function (event) {
        event.preventDefault();

        const submitButton = form.querySelector(
            'button[type="submit"], input[type="submit"]'
        );

        if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = "Submitting...";
        }

        message.textContent = "Submitting your application...";

        const formData = {
            studentName: document.getElementById("studentName").value,
            studentEmail: document.getElementById("studentEmail").value,
            studentPhone: document.getElementById("studentPhone").value,
            institution: document.getElementById("institution").value,
            degree: document.getElementById("degree").value,
            internshipType: document.getElementById("internshipType").value,
            researchArea: document.getElementById("researchArea").value,
            duration: document.getElementById("duration").value,
            startDate: document.getElementById("startDate").value,
            studentMessage: document.getElementById("studentMessage").value
        };

        try {
            await fetch("https://script.google.com/macros/s/AKfycbyRlPPBw8WrJ9ablMHghjS39duapPn8aXvBD9w7dXInpsO0sqDuze2HcXEuTsk-e5kq/exec", {
    method: "POST",
    body: JSON.stringify(formData)
});

            message.textContent =
                "Your application has been sent. Please wait for confirmation.";

            form.reset();

        } catch (error) {
            console.error("Application submission error:", error);

            message.textContent =
                "Unable to submit your application. Please try again.";
        }

        if (submitButton) {
            submitButton.disabled = false;
            submitButton.textContent = "Submit Application";
        }
    });
});
