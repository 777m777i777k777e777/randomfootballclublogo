// ==========================================
// CONFIGURATION
// ==========================================
const LOGO_EXTENSION = 'png';
const LOGOS_FOLDER_PATH = 'https://pub-e180267a78614921b022128e601edd36.r2.dev/';
const DATA_FILE = 'logos_clean.json';
const HISTORY_LIMIT = 500;
const LOGO_TIMEOUT = 15000;

// ==========================================
// STATE
// ==========================================
let logosData = {};
let availableIds = [];
let isLoading = true;
const history = [];
let historyIndex = -1;
let currentClub = null;
let logoTimeout;

// ==========================================
// DATA LOADING
// ==========================================
async function loadData() {
    try {
        const response = await fetch(DATA_FILE);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        
        logosData = await response.json();
        if (!logosData || typeof logosData !== 'object' || Array.isArray(logosData)) {
            throw new Error('Invalid club catalog');
        }
        availableIds = Object.keys(logosData);
        if (!availableIds.length) throw new Error('Empty club catalog');
        
        const button = document.getElementById('randomButton');
        button.disabled = false;
        button.textContent = 'GO';
        isLoading = false;
    } catch (error) {
        const button = document.getElementById('randomButton');
        button.disabled = true;
        button.textContent = 'ERROR';
        document.getElementById('clubName').textContent = 'Error loading data';
        document.getElementById('result').hidden = false;
        isLoading = false;
    }
}

// ==========================================
// HELPERS
// ==========================================
function getClubName(id) {
    const name = logosData[id.toString()];
    return (typeof name === 'string' && name.trim()) ? name : `Club #${id}`;
}

function buildLogoUrl(clubId) {
    return `${LOGOS_FOLDER_PATH}${clubId}.${LOGO_EXTENSION}`;
}

// ==========================================
// DISPLAY CLUB
// ==========================================
function showClubById(clubId, clubName) {
    const previousImage = document.getElementById('clubLogo');
    const img = document.createElement('img');
    const nameEl = document.getElementById('clubName');
    const resultDiv = document.getElementById('result');

    currentClub = { clubId, clubName };
    nameEl.textContent = clubName;
    img.id = previousImage.id;
    img.width = Number(previousImage.getAttribute('width'));
    img.height = Number(previousImage.getAttribute('height'));
    img.decoding = previousImage.decoding;
    img.alt = `${clubName} football club logo`;
    img.style.opacity = '0';

    clearTimeout(logoTimeout);
    let settled = false;
    const finish = (loaded) => {
        if (settled || !img.isConnected) return;
        settled = true;
        clearTimeout(logoTimeout);
        if (loaded) {
            img.style.opacity = '1';
        } else {
            img.removeAttribute('src');
            img.alt = '';
            nameEl.textContent = `${clubName} (image missing)`;
        }
    };
    img.addEventListener('load', () => finish(true), { once: true });
    img.addEventListener('error', () => finish(false), { once: true });

    previousImage.replaceWith(img);
    resultDiv.hidden = false;
    logoTimeout = setTimeout(() => finish(false), LOGO_TIMEOUT);
    img.src = buildLogoUrl(clubId);
}

// ==========================================
// RANDOM CLUB
// ==========================================
function showRandomClub() {
    if (isLoading) return;
    if (availableIds.length === 0) return;
    
    const currentIndex = currentClub && availableIds.length > 1
        ? availableIds.indexOf(currentClub.clubId)
        : -1;
    let nextIndex = Math.floor(Math.random() * (availableIds.length - Number(currentIndex >= 0)));
    if (currentIndex >= 0 && nextIndex >= currentIndex) nextIndex++;
    const clubId = availableIds[nextIndex];
    const clubName = getClubName(clubId);
    
    showClubById(clubId, clubName);
    
    if (historyIndex < history.length - 1) history.splice(historyIndex + 1);
    history.push({ clubId, clubName });
    if (history.length > HISTORY_LIMIT) history.shift();
    historyIndex = history.length - 1;
    updateBackButton();
    updateHistoryDots();
}

// ==========================================
// HISTORY NAVIGATION
// ==========================================
function goBack() {
    if (historyIndex > 0) {
        historyIndex--;
        const prev = history[historyIndex];
        showClubById(prev.clubId, prev.clubName);
        updateBackButton();
        updateHistoryDots();
    }
}

function jumpToHistory(index) {
    historyIndex = index;
    const item = history[index];
    showClubById(item.clubId, item.clubName);
    updateBackButton();
    updateHistoryDots();
}

function updateBackButton() {
    const btn = document.getElementById('backButton');
    btn.classList.toggle('active', historyIndex > 0);
    btn.disabled = historyIndex <= 0;
}

function updateHistoryDots() {
    const container = document.getElementById('historyDots');
    const recent = history.slice(-10);
    const startIndex = history.length - recent.length;
    
    container.innerHTML = '';
    recent.forEach((h, i) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.className = 'history-dot';
        dot.setAttribute('data-name', h.clubName);
        dot.setAttribute('aria-label', `Show ${h.clubName}`);
        if (startIndex + i === historyIndex) dot.setAttribute('aria-current', 'true');
        dot.addEventListener('click', () => jumpToHistory(startIndex + i));
        container.appendChild(dot);
    });
}

// ==========================================
// FEEDBACK FORM
// ==========================================
function setupFeedback() {
    const btn = document.getElementById('feedbackBtn');
    const modal = document.getElementById('feedbackModal');
    const closeBtn = document.querySelector('.close');
    const form = document.getElementById('feedbackForm');
    const status = document.getElementById('feedbackStatus');
    const message = document.getElementById('feedbackText');
    const sendButton = document.getElementById('sendFeedback');
    const background = document.querySelectorAll('body > button, body > .site, body > .history-dots');
    let dialogSession = 0;
    let sending = false;
    let closeTimer;

    const closeModal = () => {
        modal.hidden = true;
        clearTimeout(closeTimer);
        closeTimer = undefined;
        status.textContent = '';
        background.forEach((element) => { element.inert = false; });
        btn.focus();
    };
    btn.addEventListener('click', () => {
        dialogSession++;
        document.getElementById('feedbackClub').value = currentClub ? `${currentClub.clubName} (ID: ${currentClub.clubId})` : 'No club selected';
        modal.hidden = false;
        background.forEach((element) => { element.inert = true; });
        message.focus();
    });
    closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });
    modal.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeModal();
        if (event.key !== 'Tab') return;

        if (event.shiftKey && event.target === closeBtn) {
            event.preventDefault();
            sendButton.focus();
        } else if (!event.shiftKey && event.target === sendButton) {
            event.preventDefault();
            closeBtn.focus();
        }
    });

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (sending || closeTimer !== undefined) return;

        const session = dialogSession;
        const isCurrentSession = () => !modal.hidden && session === dialogSession;
        sending = true;
        sendButton.setAttribute('aria-disabled', 'true');
        message.readOnly = true;
        status.textContent = '';
        try {
            const response = await fetch(form.action, {
                method: 'POST',
                body: new FormData(form),
                headers: { Accept: 'application/json' },
                signal: AbortSignal.timeout(15000)
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            form.reset();
            if (isCurrentSession()) {
                status.textContent = 'Thanks! Report sent.';
                status.style.color = '#4CAF50';
                closeTimer = setTimeout(closeModal, 1500);
            }
        } catch {
            if (isCurrentSession()) {
                status.textContent = 'Error. Please try again.';
                status.style.color = '#ff4444';
            }
        } finally {
            sending = false;
            message.readOnly = false;
            sendButton.removeAttribute('aria-disabled');
        }
    });
}

// ==========================================
// INITIALIZATION
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('randomButton');
    button.disabled = true;
    button.textContent = 'Loading...';
    
    loadData();
    setupFeedback();
    
    button.addEventListener('click', showRandomClub);
    document.getElementById('backButton').addEventListener('click', goBack);
    
    document.addEventListener('keydown', (event) => {
        if (!document.getElementById('feedbackModal').hidden || event.target.closest('#feedbackModal')) return;
        if (event.code === 'Space' && !event.target.matches('input, textarea, button')) {
            event.preventDefault();
            if (!isLoading && !button.disabled) showRandomClub();
        }
        if (event.code === 'ArrowLeft' && !event.target.matches('input, textarea')) {
            event.preventDefault();
            if (historyIndex > 0) goBack();
        }
    });
});
