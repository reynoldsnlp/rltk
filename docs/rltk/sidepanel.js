/**
 * Side Panel UI Logic for RLTK Extension
 *
 * This script manages the user interface in the side panel.
 * It handles:
 * 1. User interactions (selecting topics, filters, activities).
 * 2. Communicating with the background script to trigger page enhancement.
 * 3. Managing the state of the UI (buttons, loading indicators).
 * 4. Persisting user selections per tab.
 * 5. Handling permission requests and access checks.
 */

/** Escapes text (page, user, or error text) for interpolation into HTML. */
function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

class RussianToolsSidePanel {
    constructor() {
        this.isProcessing = false;
        this.freqDict = null;
        this.pageEnhanced = false;
        this.readingTutorRestoreHash = null;
        this.readingTutorValidationHash = null;
        this.lastReadingTutorSelectionHash = null;
        this.readingTutorInstructionsDismissed = false;
        this.lastReadingTutorSelectionIndex = null;
        this.lastReadingTutorSelectionData = null;
        this.readingTutorSelectionToken = 0;
        this.lastEnhancement = null;
        this.minDistanceKey = 'rltk_token_selector_minDistance';
        this.defaultMinDistance = 5;
        this.lastSavedMinDistance = null;
        this.tabStateHandlers = [];
        this.tabStateHandlersInitialized = false;
        this.isApplyingTabState = false;
        this.saveStateTimer = null;
        this.grammarHighlighterState = { activeTags: [], ignoreAmbiguity: false, highlightAmbiguity: false };
        this.devMode = false;
        this.lastWritingInput = '';
        this.lastWritingTokens = null;
        this.lastWritingSelectedErrorIndex = null;
        this.tabAccessCache = new Map();
        this.tabSwitchToken = 0;
        this.processingContext = null;
        this.readingTutorActivationToken = 0;
        this.lastRootsSummary = null;
        this.spanClickOverride = false;
        this.readingTutorDirty = false;
        this.readingTutorStressMode = 'mark';
        this.readingTutorFont = 'orig';
        this.readingTutorSelectionAnalysisActive = false;
        this.pendingSelectionAnalysis = false;
        this.readingTutorProcessing = false;
        this.readingTutorPaused = false;
        this.readingTutorBatchInProgress = false;
        this.readingTutorBatchProgress = null;
        this.analysisWarning = null;
        this.vocabularyState = {
            rows: [],
            sortKey: 'll',
            sortDir: 'desc',
            totalTokens: 0,
            quizMode: false,
            hideFunctionWords: false,
            // Words picked for export, keyed by row.key; kept across page refreshes.
            exportRows: new Map(),
            visibleRows: []
        };
        this.freqDictTotal = null;
        this.freqLemmaTotals = null;

        const urlParams = new URLSearchParams(window.location.search);
        this.debugTabId = urlParams.get('debugTabId') ? parseInt(urlParams.get('debugTabId')) : null;

        this.currentTabId = null;
        this.hasSelection = false;
        this.userHasInteracted = false;
        this.operationLock = Promise.resolve();
        this.lastReadingTutorSubTab = 'vocabulary';

        this.init();
    }

    async runExclusive(fn) {
        const currentLock = this.operationLock;
        let releaseLock;
        this.operationLock = new Promise(resolve => releaseLock = resolve);

        try {
            await currentLock;
            await fn();
        } finally {
            releaseLock();
        }
    }

    /**
     * Returns a user-friendly error message if the error is from the language processing pipeline,
     * otherwise returns null.
     */
    getLanguageProcessingErrorMessage(errorMessage) {
        const processingErrorPatterns = [
            'Processing failed',
            'WASM',
            'memory',
            'tokenization',
            'disambiguation'
        ];
        const isProcessingError = processingErrorPatterns.some(pattern =>
            errorMessage.toLowerCase().includes(pattern.toLowerCase())
        );
        if (isProcessingError) {
            return 'The language analysis failed because of a technical error. If this problem persists, and especially if it affects multiple web pages,please contact robert_reynolds@byu.edu';
        }
        return null;
    }

    isAccessErrorMessage(message) {
        if (!message) return false;
        return message.includes('Cannot access this page') ||
            message.includes('Cannot access a chrome:// URL') ||
            message.includes('The extensions gallery cannot be scripted') ||
            message.includes('Extension manifest must request permission') ||
            message.includes('Cannot access contents of the page') ||
            message.includes('Cannot run on this system page');
    }

    /** Opens a .modal-overlay from `openId`; closes it from `closeId` or a backdrop click. */
    setupModal(modalId, openId, closeId, onOpen) {
        const modal = document.getElementById(modalId);
        const hide = () => { modal.style.display = 'none'; };
        document.getElementById(openId).addEventListener('click', () => {
            if (onOpen) onOpen();
            modal.style.display = 'flex';
        });
        document.getElementById(closeId).addEventListener('click', hide);
        modal.addEventListener('click', (event) => {
            if (event.target === modal) hide();
        });
        return modal;
    }

    /**
     * Connects to the background script to track side panel lifecycle.
     */
    connectToBackground(tabId) {
        // Establish a long-lived connection to the background script.
        // This allows the background script to detect when the side panel is closed (port disconnects)
        // and restore every page whose DOM we modified.
        // We include the tabId in the name so the background script knows which tab to clean up.
        if (tabId) this.connectedTabId = tabId;
        const name = this.connectedTabId ? `sidepanel-${this.connectedTabId}` : 'sidepanel';
        try {
            this.port = chrome.runtime.connect({ name: name });
        } catch (e) {
            this.port = null;
            return;
        }

        this.port.onDisconnect.addListener(() => {
            this.port = null;
            // The port drops in two cases:
            //   1. The side panel is closing. The page is being torn down, so the
            //      deferred reconnect below never runs and the background proceeds
            //      to restore modified pages. (This is the intended cleanup path.)
            //   2. The background service worker was terminated/restarted while the
            //      panel is still open. MV3 workers go idle aggressively, and a fresh
            //      worker starts with no record of this panel. We must reconnect so it
            //      keeps tracking us and can clean up when the panel really closes.
            // Deferring via setTimeout distinguishes the two: a closing panel's JS
            // context is destroyed before the timer fires, so only case 2 reconnects.
            setTimeout(() => {
                if (this.panelClosing) return;
                this.connectToBackground();
            }, 500);
        });
    }

    shouldHandleSelectionFromTab(senderTabId) {
        if (!senderTabId) return true;
        if (this.debugTabId) return senderTabId === this.debugTabId;
        if (this.currentTabId) return senderTabId === this.currentTabId;
        return true;
    }

    updateEnhanceButtonLabel() {
        const enhanceButton = document.getElementById('enhance-button');
        if (!enhanceButton) return;

        if (this.isProcessing) {
            enhanceButton.textContent = 'Processing...';
            return;
        }

        enhanceButton.textContent = this.hasSelection ? 'Enhance selected text' : 'Enhance';
    }

    applySelectionState(hasSelection) {
        this.hasSelection = !!hasSelection;
        this.updateEnhanceButtonLabel();
        this.scheduleTabStateSave();
        if (this.readingTutorSelectionAnalysisActive && hasSelection) {
            // New selection while in X mode — drop back to play mode.
            this.readingTutorSelectionAnalysisActive = false;
            this.updateSelectionUI();
        } else if (!this.readingTutorSelectionAnalysisActive) {
            this.updateSelectionUI();
        }
    }

    updateSelectionUI() {
        const wrapper       = document.getElementById('reading-tutor-refresh-wrapper');
        const refreshIcon   = document.querySelector('.reading-tutor-icon-refresh');
        const playIcon      = document.querySelector('.reading-tutor-icon-play');
        const stopIcon      = document.querySelector('.reading-tutor-icon-stop');
        const badge         = document.getElementById('reading-tutor-selection-badge');
        const refreshButton = document.getElementById('reading-tutor-refresh');

        if (this.readingTutorSelectionAnalysisActive) {
            if (refreshIcon) refreshIcon.style.display = 'none';
            if (playIcon)    playIcon.style.display    = 'none';
            if (stopIcon)    stopIcon.style.display    = '';
            if (wrapper)     { wrapper.classList.add('badge-visible', 'analyzed-mode'); wrapper.classList.remove('play-mode'); }
            if (badge)     { badge.classList.add('visible', 'analyzed'); }
            if (refreshButton) {
                refreshButton.title = 'Re-analyze full page';
                refreshButton.setAttribute('aria-label', 'Re-analyze full page');
            }
        } else if (this.hasSelection && this.currentTab === 'reading-tutor') {
            if (refreshIcon) refreshIcon.style.display = 'none';
            if (playIcon)    playIcon.style.display    = '';
            if (stopIcon)    stopIcon.style.display    = 'none';
            if (wrapper)     { wrapper.classList.add('badge-visible', 'play-mode'); wrapper.classList.remove('analyzed-mode'); }
            if (badge)     { badge.classList.add('visible'); badge.classList.remove('analyzed'); }
            if (refreshButton) {
                refreshButton.title = 'Analyze selected text only';
                refreshButton.setAttribute('aria-label', 'Analyze selected text only');
            }
        } else {
            if (refreshIcon) refreshIcon.style.display = '';
            if (playIcon)    playIcon.style.display    = 'none';
            if (stopIcon)    stopIcon.style.display    = 'none';
            if (wrapper)     { wrapper.classList.remove('badge-visible', 'play-mode', 'analyzed-mode'); }
            if (badge)     { badge.classList.remove('visible', 'analyzed'); }
            if (refreshButton) {
                refreshButton.title = 'Force re-analysis of page';
                refreshButton.setAttribute('aria-label', 'Force re-analysis of page');
            }
        }
    }

    async syncSelectionStateFromTab(tabId = null) {
        const targetTabId = tabId || await this.getTargetTabId();
        if (!targetTabId) return;
        const response = await this.quietSend(targetTabId, { action: 'get_selection_state' });
        if (response) this.applySelectionState(response.hasSelection);
    }

    /**
     * Sends a message to a tab's content script and returns the reply. A missing
     * receiver (content script not injected yet) is expected and ignored; any
     * other error is logged. Returns undefined on error.
     */
    async quietSend(tabId, message) {
        try {
            return await chrome.tabs.sendMessage(tabId, message);
        } catch (e) {
            if (!/Receiving end does not exist|Could not establish connection/.test(e?.message)) {
                console.warn(`Message "${message.action}" to tab ${tabId} failed:`, e);
            }
            return undefined;
        }
    }

    updateSpanClickOverrideButton() {
        const checkbox = document.getElementById('span-click-override-toggle');
        if (!checkbox) return;
        checkbox.checked = this.spanClickOverride;
    }

    async pushSpanClickOverrideToContent(enabled, tabId = null) {
        const targetTabId = tabId || await this.getTargetTabId();
        if (targetTabId) {
            await this.quietSend(targetTabId, { action: 'set_span_click_override', enabled: !!enabled });
        }
    }

    applySpanClickOverrideState(enabled, options = {}) {
        this.spanClickOverride = !!enabled;
        this.updateSpanClickOverrideButton();

        if (options.push !== false) {
            this.pushSpanClickOverrideToContent(this.spanClickOverride, options.tabId);
        }

        if (options.persist !== false && !this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    setReadingTutorDirty(isDirty) {
        this.readingTutorDirty = !!isDirty;
        const refreshButton = document.getElementById('reading-tutor-refresh');
        if (refreshButton) {
            if (this.readingTutorDirty) {
                refreshButton.setAttribute('data-dirty', 'true');
                const tooltip = 'Changes detected. Click to refresh the analysis.';
                refreshButton.setAttribute('title', tooltip);
                refreshButton.setAttribute('aria-label', tooltip);
            } else {
                refreshButton.removeAttribute('data-dirty');
                refreshButton.setAttribute('title', 'Force re-analysis of page');
                refreshButton.setAttribute('aria-label', 'Force re-analysis of page');
            }
        }
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    setReadingTutorStressMode(mode) {
        this.readingTutorStressMode = mode || 'mark';
        const stressSelect = document.getElementById('reading-tutor-stress');
        if (stressSelect) stressSelect.value = this.readingTutorStressMode;
        const targetTabId = this.debugTabId || this.currentTabId;
        if (targetTabId) {
            this.quietSend(targetTabId, { action: 'reading_tutor_set_stress', mode: this.readingTutorStressMode });
        }
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    setReadingTutorFont(font) {
        this.readingTutorFont = font || 'orig';
        document.getElementById('reading-tutor-font').value = this.readingTutorFont;
        const targetTabId = this.debugTabId || this.currentTabId;
        if (targetTabId) {
            this.quietSend(targetTabId, { action: 'reading_tutor_set_font', font: this.readingTutorFont });
        }
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    setReadingTutorProcessing(isProcessing) {
        const wasProcessing = this.readingTutorProcessing;
        this.readingTutorProcessing = !!isProcessing;
        const refreshButton = document.getElementById('reading-tutor-refresh');
        const spinner = document.getElementById('reading-tutor-spinner');
        const pauseButton = document.getElementById('reading-tutor-pause');
        const resumeButton = document.getElementById('reading-tutor-resume');
        const progressLabel = document.getElementById('reading-tutor-batch-progress');

        if (this.readingTutorPaused) {
            return;
        }

        const refreshWrapper = document.getElementById('reading-tutor-refresh-wrapper');
        if (refreshWrapper) refreshWrapper.style.display = isProcessing ? 'none' : 'inline-flex';
        if (spinner) {
            spinner.style.display = 'inline-flex';
            spinner.style.visibility = isProcessing ? 'visible' : 'hidden';
        }
        if (pauseButton) pauseButton.style.display = isProcessing ? 'inline-flex' : 'none';
        if (resumeButton) resumeButton.style.display = 'none';
        if (progressLabel) {
            progressLabel.style.display = this.readingTutorBatchInProgress ? 'inline-flex' : 'none';
        }
        this.updateAnalysisWarningUI();
        if (!isProcessing && this.currentTab === 'reading-tutor' && this.lastReadingTutorSubTab === 'vocabulary') {
            this.updateVocabularyTable({ resetSort: true });
        }
        if (wasProcessing && !isProcessing && !this.isApplyingTabState && this.readingTutorStressMode !== 'none') {
            this.setReadingTutorStressMode(this.readingTutorStressMode);
        }
        // A reloaded page has lost the font; set it again once its words are back.
        if (wasProcessing && !isProcessing && !this.isApplyingTabState && this.readingTutorFont !== 'orig') {
            this.setReadingTutorFont(this.readingTutorFont);
        }
        if (wasProcessing && !isProcessing && this.pendingSelectionAnalysis) {
            this.readingTutorSelectionAnalysisActive = true;
            this.pendingSelectionAnalysis = false;
            this.updateSelectionUI();
            const clearTabId = this.debugTabId || this.currentTabId;
            if (clearTabId) {
                this.quietSend(clearTabId, { action: 'clear_selection' });
                this.quietSend(clearTabId, { action: 'set_selection_boundary_style' });
            }
        }
    }

    setReadingTutorPaused(isPaused) {
        this.readingTutorPaused = !!isPaused;
        const refreshButton = document.getElementById('reading-tutor-refresh');
        const spinner = document.getElementById('reading-tutor-spinner');
        const pauseButton = document.getElementById('reading-tutor-pause');
        const resumeButton = document.getElementById('reading-tutor-resume');
        const progressLabel = document.getElementById('reading-tutor-batch-progress');

        const refreshWrapper = document.getElementById('reading-tutor-refresh-wrapper');
        if (isPaused) {
            if (spinner) {
                spinner.style.display = 'inline-flex';
                spinner.style.visibility = 'hidden';
            }
            if (pauseButton) pauseButton.style.display = 'none';
            if (resumeButton) resumeButton.style.display = 'inline-flex';
            if (refreshWrapper) refreshWrapper.style.display = 'none';
            if (progressLabel) {
                progressLabel.style.display = this.readingTutorBatchInProgress ? 'inline-flex' : 'none';
            }
            return;
        }

        if (resumeButton) resumeButton.style.display = 'none';
        const showProcessing = this.readingTutorProcessing || this.readingTutorBatchInProgress;
        if (showProcessing) {
            if (refreshWrapper) refreshWrapper.style.display = 'none';
            if (spinner) {
                spinner.style.display = 'inline-flex';
                spinner.style.visibility = 'visible';
            }
            if (pauseButton) pauseButton.style.display = 'inline-flex';
            if (progressLabel) {
                progressLabel.style.display = this.readingTutorBatchInProgress ? 'inline-flex' : 'none';
            }
        } else {
            if (refreshWrapper) refreshWrapper.style.display = 'inline-flex';
            if (spinner) {
                spinner.style.display = 'inline-flex';
                spinner.style.visibility = 'hidden';
            }
            if (pauseButton) pauseButton.style.display = 'none';
            if (progressLabel) progressLabel.style.display = 'none';
        }

        this.updateAnalysisWarningUI();

        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    updateReadingTutorBatchProgress(progress) {
        const progressLabel = document.getElementById('reading-tutor-batch-progress');
        if (!progressLabel) return;

        if (!progress || !progress.total || progress.total <= 0) {
            progressLabel.textContent = '';
            progressLabel.style.display = 'none';
            return;
        }

        const total = Number(progress.total || 0);
        const processed = Number(progress.processed || 0);
        const current = Math.min(total, Math.max(1, processed + 1));
        progressLabel.textContent = `${current}/${total}`;
        progressLabel.style.display = 'inline-flex';
    }

    async pauseReadingTutorProcessing() {
        // Register the paused state synchronously, before awaiting the abort
        // round-trip. Otherwise a batch completion that races in during the
        // await is handled while readingTutorPaused is still false and falls
        // into the "completed" branch, which clears the progress
        // label and resets the paused state — the pause would lose the race.
        // Setting it first makes the abort win: any progress arriving after is
        // handled by the paused branch, which keeps the label visible.
        this.readingTutorActivationToken++;
        this.readingTutorProcessing = false;
        this.isProcessing = false;
        this.processingContext = null;
        this.setReadingTutorPaused(true);

        const targetTabId = await this.getTargetTabId();
        if (targetTabId) {
            await this.quietSend(targetTabId, { action: 'abort' });
        }
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }

    async sendReadingTutorWatch(enabled, tabId = null) {
        const targetTabId = tabId || await this.getTargetTabId();
        if (targetTabId) await this.quietSend(targetTabId, { action: 'reading_tutor_watch', enabled: !!enabled });
    }

    async ackReadingTutorRefresh(tabId = null) {
        const targetTabId = tabId || await this.getTargetTabId();
        if (targetTabId) await this.quietSend(targetTabId, { action: 'reading_tutor_ack_refresh' });
    }

    async getActiveTabId() {
        if (this.debugTabId) return this.debugTabId;

        const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
        return tabs.length > 0 ? tabs[0].id : null;
    }

    async getTargetTabId() {
        if (this.debugTabId) return this.debugTabId;
        if (this.currentTabId) return this.currentTabId;
        return this.getActiveTabId();
    }

    async getCurrentTabUrl(tabId = null) {
        try {
            const targetTabId = tabId || await this.getTargetTabId();
            if (!targetTabId) return 'unknown';
            const tab = await chrome.tabs.get(targetTabId);
            return tab?.url || 'unknown';
        } catch (e) {
            return 'unknown';
        }
    }

    isLatestTabSwitch(token) {
        return token === this.tabSwitchToken;
    }

    /**
     * Initializes the side panel: sets up listeners, loads state, and checks access.
     */
    async init() {
        // Mark when the panel page is being torn down so the port's onDisconnect
        // handler does not attempt to reconnect (which would cancel cleanup).
        window.addEventListener('pagehide', () => { this.panelClosing = true; });

        this.setupEventListeners();
        this.registerDefaultTabStateHandlers();
        this.initFontSize();
        await this.initDevMode();

        await this.loadDensitySetting();
        // Hide density controls by default; they are only shown for MC/Cloze after selection.
        this.toggleDensitySection('unselected');

        // Load state for the current tab
        let tabs;
        if (this.debugTabId) {
            tabs = [{ id: this.debugTabId }];
        } else {
            tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
        }

        if (tabs.length > 0) {
            const tabId = tabs[0].id;
            this.currentTabId = tabId;
            this.connectToBackground(tabId);
            await this.loadTabState(tabId);
            await this.checkAccess(tabId);
            await this.syncSelectionStateFromTab();
        }

        // Listen for tab activation to switch state
        chrome.tabs.onActivated.addListener((activeInfo) => {
            this.handleTabActivated(activeInfo);
        });

        // Listen for tab updates (navigation)
        chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
            if (changeInfo.status === 'complete' && tab.active) {
                (async () => {
                    await this.checkAccess(tabId);
                    if (!this.isActiveTab(tabId)) return;
                    if (this.currentTab === 'reading-tutor') {
                        await this.activateReadingTutor();
                        return;
                    }
                    if (this.currentTab === 'reading-activities') {
                        await this.restorePage();
                    }
                })();
            }
        });

        // Listen for access granted message
        chrome.runtime.onMessage.addListener((message) => {
            if (message.action === 'access_granted') {
                if (!message.tabId) return;
                (async () => {
                    await this.checkAccess(message.tabId);
                    if (!this.isActiveTab(message.tabId)) return;
                    const hasAccess = this.tabAccessCache.get(message.tabId);
                    if (hasAccess === true) {
                        this.checkPageStatus(message.tabId);
                        if (this.currentTab === 'reading-tutor') {
                            await this.ensureReadingTutorActive();
                        }
                    }
                })();
            }
        });

        // Initialize the active tab
        if (!this.userHasInteracted) {
            const activeTabButton = document.querySelector('.tab-button.active');
            if (activeTabButton) {
                const tabName = activeTabButton.dataset.tab;
                await this.switchTab(tabName);
            }
        } else if (this.currentTab === 'reading-tutor') {
            // The user switched tabs before checkAccess() finished, so that switch
            // skipped activation (access was still unknown). Activate now.
            await this.ensureReadingTutorActive();
        }
    }

    async handleTabActivated(activeInfo) {
        const token = ++this.tabSwitchToken;
        // A pending debounced save would resolve the tab id after the switch and
        // write this tab's state into the new tab's key; the switch saves it below.
        clearTimeout(this.saveStateTimer);
        // Update modal state immediately to avoid lag during long-running work.
        this.applyCachedAccessState(activeInfo.tabId);
        // The onActivated listener does not await this method, so tab activation never
        // blocks; runExclusive serializes the save/load with other locked operations.
        await this.runExclusive(async () => {
            if (this.currentTabId) {
                await this.saveTabState(this.currentTabId);
            }

            this.currentTabId = activeInfo.tabId;
            this.applyCachedAccessState(activeInfo.tabId);
            await this.loadTabState(activeInfo.tabId);

            if (!this.isLatestTabSwitch(token)) return;

            // Wait for access check to complete before activating Reading Tutor
            await this.checkAccess(activeInfo.tabId);
            await this.syncSelectionStateFromTab(activeInfo.tabId);

            if (!this.isLatestTabSwitch(token)) return;

            if (this.currentTab === 'reading-tutor' && this.tabAccessCache.get(activeInfo.tabId) === true) {
                await this.ensureReadingTutorActive();
            }
        });
    }

    /**
     * Checks if the extension has access to the given tab.
     * If not, shows a modal prompting the user to grant access.
     */
    async checkAccess(tabId) {
        if (!this.isActiveTab(tabId)) return;
        // The tab may have closed; chrome.tabs.get then rejects.
        const getTab = () => chrome.tabs.get(tabId).catch(() => null);
        try {
            if (this.isChromeRestrictedUrl((await getTab())?.url)) {
                this.setAccess(tabId, 'chrome');
                return;
            }
            // Try to ping the content script
            await chrome.tabs.sendMessage(tabId, { action: 'ping' });
            if (!this.isActiveTab(tabId)) return;
            this.setAccess(tabId, true);
        } catch (error) {
            // If ping failed, try to inject via background targeting this tab
            let response;
            try {
                response = await chrome.runtime.sendMessage({ action: 'inject_content_script', tabId });
            } catch (injectError) {
                response = { success: false, error: injectError?.message };
            }
            if (!this.isActiveTab(tabId)) return;
            if (response?.success) {
                this.setAccess(tabId, true);
                return;
            }
            const tab = await getTab();
            const isChrome = String(response?.error).includes('chrome://') || this.isChromeRestrictedUrl(tab?.url);
            // The tab closed during the check: there is no access to ask for.
            if (!tab && !isChrome) return;
            this.setAccess(tabId, isChrome ? 'chrome' : false);
        }
    }

    /**
     * Records a tab's access state (true, false, or 'chrome') and updates the UI.
     */
    setAccess(tabId, state) {
        this.tabAccessCache.set(tabId, state);
        this.scheduleTabStateSave();
        if (state === true) {
            this.hideAccessModal();
            this.hideChromeAccessModal();
            this.checkPageStatus(tabId);
            this.pushSpanClickOverrideToContent(this.spanClickOverride, tabId);
            return;
        }
        if (state === 'chrome') this.showChromeAccessModal();
        else this.showAccessModal();
        if (this.currentTab === 'reading-tutor') {
            this.clearReadingTutorSelectionState({ tabId, showInstructions: true });
            this.sendReadingTutorWatch(false);
        }
    }

    showAccessModal() {
        const modal = document.getElementById('access-modal');
        if (modal) modal.style.display = 'flex';
        this.hideChromeAccessModal();
    }

    hideAccessModal() {
        const modal = document.getElementById('access-modal');
        if (modal) modal.style.display = 'none';
    }

    showChromeAccessModal() {
        const modal = document.getElementById('chrome-access-modal');
        if (modal) modal.style.display = 'flex';
        this.hideAccessModal();
    }

    hideChromeAccessModal() {
        const modal = document.getElementById('chrome-access-modal');
        if (modal) modal.style.display = 'none';
    }

    isChromeRestrictedUrl(url) {
        if (!url) return false;
        return url.startsWith('chrome://');
    }

    isActiveTab(tabId) {
        if (!tabId) return false;
        if (this.debugTabId) return tabId === this.debugTabId;
        if (!this.currentTabId) return false;
        return tabId === this.currentTabId;
    }

    applyCachedAccessState(tabId) {
        const cached = this.tabAccessCache.get(tabId);
        if (cached === true) {
            this.hideAccessModal();
            this.hideChromeAccessModal();
        } else if (cached === false) {
            this.showAccessModal();
            this.hideChromeAccessModal();
        } else if (cached === 'chrome') {
            this.showChromeAccessModal();
        } else {
            // Clear stale modal state until we confirm access for this tab.
            this.hideAccessModal();
            this.hideChromeAccessModal();
        }
    }

    /**
     * Checks if the current page is already enhanced and updates UI accordingly.
     */
    async checkPageStatus(tabId = null) {
        try {
            const targetTabId = tabId || await this.getTargetTabId();
            if (!targetTabId) return;
            const response = await chrome.runtime.sendMessage({ action: 'get_status', tabId: targetTabId });
            const isEnhanced = response?.success && response.data?.isEnhanced;
            if (isEnhanced) {
                this.setCompletedState();
            } else {
                this.setInitialState();
            }
        } catch (error) {
            // Ignore errors, likely just not enhanced or script not ready
        }
    }

    /**
     * Dev mode (set on the extension options page, or `?dev=true` in the URL, e.g. on
     * the website) reveals `.dev-only` elements. Toggling it re-applies Grammar
     * Highlighter styles so dev-only highlights follow. Enhance requests carry
     * it, so Reading Tutor spans show their readings for inspection; pages
     * enhanced before it was turned on need a refresh.
     */
    initDevMode() {
        const urlDevMode = new URLSearchParams(window.location.search).get('dev') === 'true';
        const apply = (on) => {
            this.devMode = urlDevMode || !!on;
            document.body.classList.toggle('dev-mode', this.devMode);
            if (this.currentTab === 'reading-tutor') {
                this.updateGrammarHighlighterHighlighting();
            }
        };
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && changes.rltk_dev_mode) apply(changes.rltk_dev_mode.newValue);
        });
        return new Promise(resolve => chrome.storage.local.get(['rltk_dev_mode'], (res) => {
            apply(res.rltk_dev_mode);
            resolve();
        }));
    }

    initFontSize() {
        const ids = ['translations-and-tables-subtab', 'grammar-highlighter-subtab', 'vocabulary-subtab'];
        const MIN = 10;
        const setSize = (px) => ids.forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.fontSize = px + 'px';
        });
        chrome.storage.local.get(['fontSize'], (result) => {
            if (result.fontSize) setSize(parseFloat(result.fontSize));
        });
        document.querySelector('.font-size-up').addEventListener('click', () => {
            const el = document.getElementById('translations-and-tables-subtab');
            const next = parseFloat(getComputedStyle(el).fontSize) + 1;
            setSize(next);
            chrome.storage.local.set({ fontSize: next + 'px' });
        });
        document.querySelector('.font-size-down').addEventListener('click', () => {
            const el = document.getElementById('translations-and-tables-subtab');
            const next = Math.max(parseFloat(getComputedStyle(el).fontSize) - 1, MIN);
            setSize(next);
            chrome.storage.local.set({ fontSize: next + 'px' });
        });
    }

    setupEventListeners() {
        // Tab navigation
        document.querySelectorAll('.tab-button').forEach(button => {
            button.addEventListener('click', (e) => {
                this.userHasInteracted = true;
                this.switchTab(e.target.dataset.tab, { persist: true });
            });
        });

        // The sticky sub-tab bar sits just below the sticky tab bar, whose height varies
        // (tab labels can wrap).
        const tabNav = document.querySelector('.tab-navigation');
        new ResizeObserver(() => {
            document.body.style.setProperty('--tab-nav-height', `${tabNav.offsetHeight}px`);
        }).observe(tabNav);

        // Sub-tab navigation
        document.querySelectorAll('.sub-tab-button').forEach(button => {
            button.addEventListener('click', (e) => {
                this.userHasInteracted = true;
                this.switchSubTab(e.target.dataset.subtab, { persist: true });
            });
        });

        this.setupVocabularySortButtons();
        this.setupVocabularyQuizToggle();
        this.setupVocabularyFunctionWordFilter();
        this.setupVocabularyExport();
        this.setupModal('ambiguity-info-modal', 'ambiguity-info', 'ambiguity-info-close');
        this.setupVocabularyCopyHandler();
        this.setupVocabHelpTooltips();

        this.initializeWritingTab();

        // Morphology settings
        ['ignore-ambiguity', 'highlight-ambiguity'].forEach(id => {
            const checkbox = document.getElementById(id);
            if (!checkbox) return;
            checkbox.addEventListener('change', () => {
                this.updateGrammarHighlighterHighlighting();
                this.syncGrammarHighlighterStateFromUI();
                this.saveTabState();
            });
        });

        // Topic selection
        document.getElementById('topic-menu').addEventListener('change', (e) => {
            this.onTopicChange(e.target.value);
            this.saveTabState();
        });

        // Filter selection
        document.getElementById('filter-menu').addEventListener('change', () => {
            this.toggleEnhanceButton();
            this.updateActivityGuide();
            this.saveTabState();
        });

        // Activity selection
        document.getElementById('activity-menu').addEventListener('change', () => {
            this.toggleEnhanceButton();
            this.toggleDensitySection();
            this.updateActivityGuide();
            this.updateRootsSummaryVisibility();
            this.saveTabState();
        });

        const densitySlider = document.getElementById('density-slider');
        if (densitySlider) {
            // 'change' fires on release; 'input' would re-enhance on every drag tick
            densitySlider.addEventListener('change', (e) => {
                this.onDensityChange(e.target.value);
            });
        }

        // Action buttons
        document.getElementById('enhance-button').addEventListener('click', () => {
            console.log('SIDEPANEL: Enhance button clicked');
            this.enhancePage();
        });

        // Listen for reading tutor selection
        chrome.runtime.onMessage.addListener((message) => {
            if (message.action === 'reading_tutor_selection') {
                this.handleReadingTutorTokenClick(message);
            }
        });

        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.action === 'roots_summary') {
                if (!this.shouldHandleSelectionFromTab(sender?.tab?.id || message.tabId)) return;
                this.renderRootsSummary(message.summary || []);
            }
        });

        // Listen for selection state updates from the page
        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.action === 'selection_state') {
                if (!this.shouldHandleSelectionFromTab(sender?.tab?.id)) return;
                this.applySelectionState(message.hasSelection);
            }
        });

        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.action === 'reading_tutor_dirty') {
                if (!this.shouldHandleSelectionFromTab(sender?.tab?.id || message.tabId)) return;
                if (this.currentTab !== 'reading-tutor') return;
                this.setReadingTutorDirty(true);
                if (message.hash) {
                    this.readingTutorValidationHash = message.hash;
                }
            }
        });

        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.action === 'analysis_error') {
                if (!this.shouldHandleSelectionFromTab(sender?.tab?.id || message.tabId)) return;
                this.setAnalysisWarning(message.details || {}, sender);
            }
        });

        chrome.runtime.onMessage.addListener((message, sender) => {
            if (message.action === 'reading_tutor_batch_progress') {
                if (!this.shouldHandleSelectionFromTab(sender?.tab?.id || message.tabId)) return;
                if (this.currentTab !== 'reading-tutor') return;

                const progress = message.progress || message.data || null;
                this.readingTutorBatchProgress = progress;
                const total = Number(progress?.total || 0);
                const completed = !!progress?.completed;
                const aborted = !!progress?.aborted;

                if (!this.isApplyingTabState) {
                    this.saveTabState();
                }

                if (this.readingTutorPaused) {
                    this.updateReadingTutorBatchProgress(progress);
                    return;
                }

                if (aborted) {
                    this.updateReadingTutorBatchProgress(progress);
                } else if (total >= 1 && !completed) {
                    this.readingTutorBatchInProgress = true;
                    this.setReadingTutorProcessing(true);
                    this.updateReadingTutorBatchProgress(progress);
                } else if (completed) {
                    this.readingTutorBatchInProgress = false;
                    this.updateReadingTutorBatchProgress(null);
                    this.isProcessing = false;
                    if (this.processingContext === 'reading-tutor') {
                        this.processingContext = null;
                    }
                    this.readingTutorPaused = false;
                    this.setReadingTutorProcessing(false);
                    const tabId = sender?.tab?.id || message.tabId || this.currentTabId;
                    if (tabId) {
                        this.ackReadingTutorRefresh(tabId);
                        this.sendReadingTutorWatch(true, tabId);
                    }
                }
            }
        });

        document.getElementById('restore-button').addEventListener('click', () => {
            this.restorePage();
        });

        // Dismiss instructions
        const dismissButton = document.getElementById('dismiss-instructions');
        if (dismissButton) {
            dismissButton.addEventListener('click', () => {
                const instructions = document.getElementById('reading-tutor-instructions');
                if (instructions) instructions.style.display = 'none';
                this.readingTutorInstructionsDismissed = true;
                this.saveTabState();
            });
        }

        const stressSelect = document.getElementById('reading-tutor-stress');
        if (stressSelect) {
            stressSelect.addEventListener('change', () => {
                this.setReadingTutorStressMode(stressSelect.value);
            });
        }

        const fontSelect = document.getElementById('reading-tutor-font');
        fontSelect.addEventListener('change', () => this.setReadingTutorFont(fontSelect.value));

        const refreshButton = document.getElementById('reading-tutor-refresh');
        if (refreshButton) {
            refreshButton.addEventListener('click', async () => {
                const commonSetup = async () => {
                    this.setReadingTutorProcessing(true);
                    this.setReadingTutorDirty(false);
                    this.clearAnalysisWarning();
                    await this.ackReadingTutorRefresh();
                    this.setReadingTutorPaused(false);
                    this.readingTutorBatchInProgress = false;
                    this.readingTutorBatchProgress = null;
                    this.updateReadingTutorBatchProgress(null);
                };

                if (this.readingTutorSelectionAnalysisActive) {
                    // X clicked — clear selection mode, full re-analysis
                    this.readingTutorSelectionAnalysisActive = false;
                    this.pendingSelectionAnalysis = false;
                    this.updateSelectionUI();
                    const clearTabId = this.debugTabId || this.currentTabId;
                    if (clearTabId) {
                        this.quietSend(clearTabId, { action: 'clear_selection' });
                    }
                    await commonSetup();
                    await this.activateReadingTutor({ force: true });
                } else if (this.hasSelection && this.currentTab === 'reading-tutor') {
                    // Play clicked — selection-only analysis
                    this.pendingSelectionAnalysis = true;
                    await commonSetup();
                    await this.activateReadingTutor({ force: true, selectionOnly: true });
                } else {
                    // Normal refresh
                    await commonSetup();
                    await this.activateReadingTutor({ force: true });
                }
            });
        }

        const selectionBadge = document.getElementById('reading-tutor-selection-badge');
        if (selectionBadge) {
            selectionBadge.addEventListener('click', () => {
                const btn = document.getElementById('reading-tutor-refresh');
                if (btn) btn.click();
            });
        }

        const analysisWarningButton = document.getElementById('reading-tutor-analysis-warning');
        if (analysisWarningButton) {
            analysisWarningButton.addEventListener('click', () => {
                if (!this.analysisWarning) return;
                this.updateAnalysisWarningUI();
                this.showAnalysisWarningModal();
            });
        }

        const analysisWarningClose = document.getElementById('analysis-error-close');
        if (analysisWarningClose) {
            analysisWarningClose.addEventListener('click', () => this.hideAnalysisWarningModal());
        }

        const analysisWarningModal = document.getElementById('analysis-error-modal');
        if (analysisWarningModal) {
            analysisWarningModal.addEventListener('click', (event) => {
                if (event.target === analysisWarningModal) {
                    this.hideAnalysisWarningModal();
                }
            });
        }

        const pauseButton = document.getElementById('reading-tutor-pause');
        if (pauseButton) {
            pauseButton.addEventListener('click', async () => {
                await this.pauseReadingTutorProcessing();
            });
        }

        const resumeButton = document.getElementById('reading-tutor-resume');
        if (resumeButton) {
            resumeButton.addEventListener('click', async () => {
                this.readingTutorBatchInProgress = true;
                this.setReadingTutorPaused(false);
                this.setReadingTutorProcessing(true);
                const spinner = document.getElementById('reading-tutor-spinner');
                if (spinner) {
                    spinner.style.display = 'inline-flex';
                    spinner.style.visibility = 'visible';
                }
                await this.activateReadingTutor({ force: true, resume: true });
            });
        }

        const spanClickOverrideToggle = document.getElementById('span-click-override-toggle');
        if (spanClickOverrideToggle) {
            spanClickOverrideToggle.addEventListener('change', (e) => {
                this.applySpanClickOverrideState(e.target.checked);
            });
        }

        this.setupModal('span-click-override-modal', 'span-click-override-help', 'span-click-override-close');
    }

    /**
     * Triggers the page enhancement process.
     * Handles permission requests if necessary.
     */
    async enhancePage() {
        // Retrying from inside runExclusive would wait on our own lock forever
        let retryAfterPermission = false;
        await this.runExclusive(async () => {
            if (this.isProcessing) {
                if (this.processingContext === 'reading-tutor' && this.currentTab !== 'reading-tutor') {
                    this.isProcessing = false;
                    this.processingContext = null;
                } else {
                    return;
                }
            }

            const targetTabId = await this.getTargetTabId();
            if (!targetTabId) return;

            await this.syncSelectionStateFromTab(targetTabId);
            const selectionOnly = this.hasSelection;

            this.isProcessing = true;
            this.processingContext = 'enhance';
            this.setProcessingState(true);
            this.clearAnalysisWarning();

            const selections = {
                topic: document.getElementById('topic-menu').value,
                filter: document.getElementById('filter-menu').value,
                activity: document.getElementById('activity-menu').value,
            };

            const shouldSkip = !selectionOnly && await this.shouldSkipEnhancement({
                tabId: targetTabId,
                selections,
                lastEnhancement: this.lastEnhancement
            });
            try {
                if (shouldSkip) {
                    this.setCompletedState();
                    return;
                }

                // Always restore first
                await chrome.runtime.sendMessage({ action: 'restore', tabId: targetTabId });

                // Store selections
                await this.saveTabState();

                // Send message through background script
                const response = await chrome.runtime.sendMessage({
                    action: 'enhance',
                    selections: selections,
                    selectionOnly: selectionOnly,
                    devMode: this.devMode,
                    tabId: targetTabId
                });

                if (!response?.success) {
                    throw new Error(response?.error || 'Enhancement failed');
                }

                // Enhancement completed successfully
                const currentHash = selectionOnly ? null : await this.fetchTextHash(targetTabId);
                this.lastEnhancement = {
                    selections: selections,
                    selectionOnly: selectionOnly,
                    textHash: currentHash
                };
                this.setCompletedState();
                this.saveTabState();

            } catch (error) {
                let errorMessage = (error && error.message) ? error.message : String(error);

                // The tab closed while enhancing: nothing to report.
                if (!await chrome.tabs.get(targetTabId).catch(() => null)) {
                    console.log(`Enhance stopped: tab ${targetTabId} was closed.`);
                    this.setInitialState();
                    return;
                }

                if (errorMessage.includes("Extension manifest must request permission")) {
                    // Try to request permission dynamically
                    try {
                        // Prefer the debug tab we were asked to enhance; fall back to the active tab.
                        if (targetTabId) {
                            const targetTab = await chrome.tabs.get(targetTabId);
                            if (targetTab?.url) {
                                const url = new URL(targetTab.url);
                                const origin = `${url.origin}/*`;

                                const granted = await chrome.permissions.request({ origins: [origin] });

                                if (granted) {
                                    // Retry enhancement with the new permission (after the lock is released).
                                    retryAfterPermission = true;
                                    return;
                                }
                            }
                        }
                    } catch (permError) {
                        console.error("Permission request failed:", permError);
                    }

                    errorMessage = "Please click the extension icon in the toolbar to re-activate the extension for this page.";
                }

                // Check if this is a language processing error and show a friendly message
                const friendlyMessage = this.getLanguageProcessingErrorMessage(errorMessage);
                if (friendlyMessage) {
                    alert(friendlyMessage);
                } else {
                    alert(`Cannot enhance this page.

${errorMessage}`);
                }
                this.setInitialState();
            } finally {
                this.isProcessing = false;
                this.processingContext = null;
                // Ensure loading is hidden if it wasn't handled by state changes
                document.getElementById('loading').style.display = 'none';
            }
        });
        if (retryAfterPermission) await this.enhancePage();
    }

    async restorePage() {
        try {
            const targetTabId = await this.getTargetTabId();
            await chrome.runtime.sendMessage({ action: 'restore', tabId: targetTabId });
        } catch (error) {
            console.error('Error restoring:', error);
        }
        this.lastEnhancement = null;
        this.setInitialState();
        this.saveTabState();
        this.clearRootsSummary();
    }

    setProcessingState(processing) {
        const enhanceButton = document.getElementById('enhance-button');
        const restoreButton = document.getElementById('restore-button');

        enhanceButton.disabled = true;
        restoreButton.disabled = true;

        this.isProcessing = processing;
        this.updateEnhanceButtonLabel();
        document.getElementById('loading').style.display = processing ? 'block' : 'none';
    }

    setCompletedState() {
        const enhanceButton = document.getElementById('enhance-button');
        const restoreButton = document.getElementById('restore-button');

        enhanceButton.disabled = false;
        this.isProcessing = false;
        this.updateEnhanceButtonLabel();

        restoreButton.disabled = false;

        document.getElementById('loading').style.display = 'none';

        this.pageEnhanced = true;
    }

    setInitialState() {
        const enhanceButton = document.getElementById('enhance-button');
        const restoreButton = document.getElementById('restore-button');

        enhanceButton.disabled = false;
        this.isProcessing = false;
        this.updateEnhanceButtonLabel();

        restoreButton.disabled = true;

        document.getElementById('loading').style.display = 'none';

        // Re-check button state based on selections
        this.toggleEnhanceButton();

        this.pageEnhanced = false;
    }

    async fetchTextHash(tabId) {
        try {
            if (!tabId) return null;
            const response = await chrome.runtime.sendMessage({ action: 'get_text_hash', tabId });
            if (response?.success) return response.data?.hash || null;
        } catch (e) {
            // ignore
        }
        return null;
    }

    async shouldSkipEnhancement({ tabId, selections, lastEnhancement }) {
        if (!tabId || !lastEnhancement) return false;
        if (lastEnhancement.selectionOnly) return false;
        if (!this.areSelectionsEqual(lastEnhancement.selections, selections)) return false;
        if (!this.pageEnhanced) return false;

        let isEnhanced = false;
        try {
            const response = await chrome.runtime.sendMessage({ action: 'get_status', tabId });
            isEnhanced = !!(response?.success && response.data?.isEnhanced);
        } catch (e) {
            return false;
        }

        if (!isEnhanced) return false;

        if (!lastEnhancement.textHash) {
            return true;
        }

        const currentHash = await this.fetchTextHash(tabId);
        if (!currentHash || currentHash !== lastEnhancement.textHash) return false;

        return true;
    }

    areSelectionsEqual(left, right) {
        if (!left || !right) return false;
        return left.topic === right.topic && left.filter === right.filter && left.activity === right.activity;
    }

    async fetchReadingTutorStatus(tabId) {
        try {
            if (!tabId) return null;
            const response = await chrome.runtime.sendMessage({ action: 'get_reading_tutor_status', tabId });
            if (response && response.success) {
                if (response.data && response.data.count !== undefined) {
                    return response.data.count || 0;
                }
            }
        } catch (e) {
            // ignore
        }
        return null;
    }

    async ensureReadingTutorActive() {
        const targetTabId = await this.getTargetTabId();
        if (!targetTabId) return;

        // Don't try to activate if we don't have access to the tab
        const hasAccess = this.tabAccessCache.get(targetTabId);
        if (hasAccess !== true) return;

        const existingCount = await this.fetchReadingTutorStatus(targetTabId);

        if (existingCount && existingCount > 0) {
            this.setReadingTutorDirty(false);
            await this.ackReadingTutorRefresh(targetTabId);
            await this.sendReadingTutorWatch(true, targetTabId);
            return;
        }

        await this.activateReadingTutor();
    }



    async switchTab(tabName, { persist = true, restoreOnExit = true } = {}) {
        const previousTab = this.currentTab;
        this.currentTab = tabName;

        // Remove active class from all tabs and buttons
        document.querySelectorAll('.tab-button').forEach(button => {
            button.classList.remove('active');
        });
        document.querySelectorAll('.tab-content').forEach(content => {
            content.classList.remove('active');
        });

        // Add active class to selected tab and button
        const activeButton = document.querySelector(`.tab-button[data-tab="${tabName}"]`);
        if (activeButton) activeButton.classList.add('active');
        const activeContent = document.getElementById(`${tabName}-tab`);
        if (activeContent) activeContent.classList.add('active');
        // Off-screen match indicators are fixed-position; hide/show them with their tab.
        this.updateMatchHint();

        // Handle Reading Tutor activation
        if (tabName === 'reading-tutor') {
            await this.ensureReadingTutorActive();
            // Restore last selected subtab
            await this.switchSubTab(this.lastReadingTutorSubTab, { persist: false });
        } else {
            if (this.processingContext === 'reading-tutor') {
                this.readingTutorActivationToken++;
                this.isProcessing = false;
                this.processingContext = null;
                document.getElementById('loading').style.display = 'none';
            }
            this.sendReadingTutorWatch(false);
            this.setReadingTutorDirty(false);
            this.setReadingTutorPaused(false);
            this.setReadingTutorProcessing(false);
            this.readingTutorBatchInProgress = false;
            this.readingTutorBatchProgress = null;
            this.updateReadingTutorBatchProgress(null);
            // Hide attribution when leaving reading tutor
            const attribution = document.getElementById('openrussian-attribution');
            if (attribution) {
                attribution.style.display = 'none';
            }

            // If leaving Reading Tutor or switching to Reading Activities, restore page
            if (restoreOnExit && previousTab === 'reading-tutor') {
                await this.runExclusive(() => this.restorePage());
            }
        }

        if (persist && !this.isApplyingTabState) {
            await this.saveTabState();
        }
    }

    async switchSubTab(subTabName, { persist = true } = {}) {
        this.lastReadingTutorSubTab = subTabName;
        // The word selected now. The clear below is sent after some awaits, so
        // it names this word: one clicked in the meantime stays selected (#174).
        const selectedIndex = this.lastReadingTutorSelectionIndex ?? null;

        const attribution = document.getElementById('openrussian-attribution');
        if (attribution) {
            attribution.style.display = (subTabName === 'translations-and-tables') ? 'block' : 'none';
        }

        document.querySelectorAll('.sub-tab-button').forEach(button => {
            button.classList.remove('active');
        });
        document.querySelectorAll('.sub-tab-content').forEach(content => {
            content.classList.remove('active');
            content.style.display = 'none';
        });

        const button = document.querySelector(`.sub-tab-button[data-subtab="${subTabName}"]`);
        if (button) button.classList.add('active');

        const content = document.getElementById(`${subTabName}-subtab`);
        if (content) {
            content.classList.add('active');
            content.style.display = 'block';
        }
        // Off-screen match indicators are fixed-position; hide/show them with their sub-tab.
        this.updateMatchHint();

        const tabId = await this.getTargetTabId();
        const currentHash = this.readingTutorRestoreHash || await this.fetchReadingTutorHash();
        const readingTutorCount = tabId ? await this.fetchReadingTutorStatus(tabId) : 0;
        const hasStoredSelection = this.lastReadingTutorSelectionData || (this.lastReadingTutorSelectionIndex !== null && this.lastReadingTutorSelectionIndex !== undefined);
        const canRestoreSelection = !!(this.lastReadingTutorSelectionHash && currentHash && this.lastReadingTutorSelectionHash === currentHash);
        const hashMismatch = !!(this.lastReadingTutorSelectionHash && currentHash && this.lastReadingTutorSelectionHash !== currentHash);

        if (subTabName === 'grammar-highlighter') {
            this.initializeGrammarHighlighterUI();

            if (tabId) {
                // Clear Translations selection
                this.quietSend(tabId, { action: 'clear_reading_tutor_selection', index: selectedIndex });
                // Apply Grammar Highlighter styles
                this.updateGrammarHighlighterHighlighting();
            }
        } else if (subTabName === 'translations-and-tables') {
            if (tabId) {
                // Drop Grammar Highlighter tag styles (keeps the ambiguity underline)
                this.updateGrammarHighlighterHighlighting();

                if (canRestoreSelection || (hasStoredSelection && !hashMismatch && readingTutorCount > 0)) {
                    // Restore Translations selection
                    if (this.lastReadingTutorSelectionIndex !== undefined && this.lastReadingTutorSelectionIndex !== null) {
                        this.quietSend(tabId, { action: 'restore_reading_tutor_selection', index: this.lastReadingTutorSelectionIndex });
                    }

                    // Restore side panel content
                    if (this.lastReadingTutorSelectionData) {
                        this.handleReadingTutorSelection(this.lastReadingTutorSelectionData);
                    }
                } else if (hasStoredSelection && !hashMismatch && !currentHash && readingTutorCount > 0) {
                    // Attempt to refresh the hash for future restores.
                    await this.syncReadingTutorHash();
                } else if (hasStoredSelection && hashMismatch) {
                    this.clearReadingTutorSelectionState({ tabId, showInstructions: true });
                }
            }
        } else if (subTabName === 'vocabulary') {
            if (tabId) this.updateGrammarHighlighterHighlighting();
            await this.updateVocabularyTable();
        }

        if (persist && !this.isApplyingTabState) {
            await this.saveTabState();
        }
    }

    isStaleActivation(token) {
        return token !== this.readingTutorActivationToken || this.currentTab !== 'reading-tutor';
    }

    async activateReadingTutor(options = {}) {
        const force = !!options.force;
        const resume = !!options.resume;
        const selectionOnly = !!options.selectionOnly;
        const activationToken = ++this.readingTutorActivationToken;
        if (!resume) {
            this.readingTutorBatchInProgress = false;
            this.readingTutorBatchProgress = null;
            this.updateReadingTutorBatchProgress(null);
        }
        this.setReadingTutorProcessing(true);
        this.setReadingTutorPaused(false);
        this.clearAnalysisWarning();
        // Show instructions
        const instructions = document.getElementById('reading-tutor-instructions');
        if (instructions) instructions.style.display = this.readingTutorInstructionsDismissed ? 'none' : 'block';

        const targetTabId = await this.getTargetTabId();
        if (targetTabId) {
            const existingCount = await this.fetchReadingTutorStatus(targetTabId);
            if (!force && existingCount && existingCount > 0) {
                // A superseded activation leaves its processing state to us.
                if (this.processingContext === 'reading-tutor') {
                    this.isProcessing = false;
                    this.processingContext = null;
                }
                this.setReadingTutorDirty(false);
                await this.ackReadingTutorRefresh(targetTabId);
                await this.sendReadingTutorWatch(true, targetTabId);
                this.setReadingTutorProcessing(false);
                return;
            }
        }

        // 1. Restore page to clear any existing activity (the page keeps the selection)
        if (!resume) {
            await this.restorePage();
        }

        if (this.currentTab !== 'reading-tutor' || activationToken !== this.readingTutorActivationToken) return;

        // 2. Trigger enhancement for Reading Tutor
        // We simulate an enhancement request with specific parameters
        const selections = {
            topic: 'reading-tutor',
            filter: 'all',
            activity: 'explore'
        };

        this.isProcessing = true;
        this.processingContext = 'reading-tutor';
        const container = document.getElementById('reading-tutor-results');

        let keepProcessingForBatches = false;
        try {
            const targetTabId = this.debugTabId || this.currentTabId;
            if (this.isStaleActivation(activationToken)) {
                return;
            }
            const resumeFromBatch = resume ? Number(this.readingTutorBatchProgress?.processed || 0) : 0;
            const response = await chrome.runtime.sendMessage({
                action: 'enhance',
                selections: selections,
                tabId: targetTabId,
                devMode: this.devMode,
                selectionOnly: selectionOnly || undefined,
                resumeFromBatch: resume ? resumeFromBatch : undefined
            });

            if (!response?.success) {
                throw new Error(response?.error);
            }

            const batching = response.data?.batching;
            if (batching) {
                keepProcessingForBatches = true;
                this.readingTutorBatchInProgress = true;
                this.setReadingTutorProcessing(true);
                if (resume) {
                    this.updateReadingTutorBatchProgress(this.readingTutorBatchProgress);
                }
                return;
            }

            if (this.isStaleActivation(activationToken)) {
                return;
            }

            if (container) container.innerHTML = '<div class="info"></div>';

            // Poll to ensure Reading Tutor content is actually injected.
            const processed = await this.waitForReadingTutorProcessed(targetTabId, { attempts: 10, delayMs: 500 });
            if (!processed) {
                // Retry once if nothing was injected (can happen if the page was still loading).
                await chrome.runtime.sendMessage({
                    action: 'enhance',
                    selections: selections,
                    devMode: this.devMode,
                    tabId: targetTabId
                });
                await this.waitForReadingTutorProcessed(targetTabId, { attempts: 10, delayMs: 500 });
            }

            if (this.isStaleActivation(activationToken)) {
                return;
            }

            this.setReadingTutorDirty(false);
            await this.ackReadingTutorRefresh(targetTabId);
            await this.sendReadingTutorWatch(true, targetTabId);
        } catch (error) {
            // A newer activation (or a tab switch) owns the UI now.
            if (this.isStaleActivation(activationToken)) return;
            this.pendingSelectionAnalysis = false;
            const errorMessage = (error && error.message) ? error.message : String(error);
            if (!this.isAccessErrorMessage(errorMessage)) {
                console.error('Error activating Reading Tutor:', error);
            }
            if (errorMessage.includes('Could not establish connection') || errorMessage.includes('Receiving end does not exist')) {
                const targetTabId = this.debugTabId || this.currentTabId;
                if (targetTabId) {
                    await this.checkAccess(targetTabId);
                }
                if (container) container.innerHTML = '<div class="info"></div>';
                return;
            }
            if (this.isAccessErrorMessage(errorMessage)) {
                const targetTabId = this.debugTabId || this.currentTabId;
                if (targetTabId) {
                    await this.checkAccess(targetTabId);
                }
                if (container) container.innerHTML = '<div class="info"></div>';
                return;
            }
            const friendlyMessage = this.getLanguageProcessingErrorMessage(errorMessage);
            const displayMessage = friendlyMessage || `Failed to activate: ${errorMessage}`;
            if (container) container.innerHTML = `<div class="error">${escapeHtml(displayMessage)}</div>`;
        } finally {
            if (!keepProcessingForBatches && !this.readingTutorBatchInProgress && !this.isStaleActivation(activationToken)) {
                this.isProcessing = false;
                if (this.processingContext === 'reading-tutor') {
                    this.processingContext = null;
                }
                this.setReadingTutorProcessing(false);
            }
        }
    }

    async waitForReadingTutorProcessed(tabId, { attempts = 10, delayMs = 500 } = {}) {
        for (let i = 0; i < attempts; i++) {
            try {
                const response = await chrome.runtime.sendMessage({
                    action: 'get_reading_tutor_status',
                    tabId: tabId
                });
                const count = response?.data?.count ?? 0;
                if (response && response.success && count > 0) {
                    return true;
                }
            } catch (e) {
                // ignore and retry
            }
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
        return false;
    }

    async fetchReadingTutorHash() {
        try {
            const targetTabId = await this.getTargetTabId();
            if (!targetTabId) return null;
            const response = await chrome.runtime.sendMessage({
                action: 'get_reading_tutor_restore_hash',
                tabId: targetTabId
            });
            if (response && response.success) {
                const hash = response.data?.hash || null;
                if (hash) return hash;
            }
        } catch (e) {
            // ignore
        }
        return null;
    }

    async syncReadingTutorHash() {
        this.readingTutorRestoreHash = await this.fetchReadingTutorHash();
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    }
}

// Initialize the side panel when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    // The "RLTK on the web" footer link is self-referential when the side panel
    // is already being served from the companion website — hide it there.
    if (/(^|\.)github\.io$/i.test(location.hostname)) {
        const webLink = document.getElementById('rltk-web-link');
        if (webLink) webLink.style.display = 'none';
    }

    // Only the extension has an options page (the website shim has no openOptionsPage).
    if (chrome.runtime.openOptionsPage) {
        const optionsLink = document.getElementById('rltk-options-link');
        optionsLink.hidden = false;
        optionsLink.addEventListener('click', (event) => {
            event.preventDefault();
            chrome.runtime.openOptionsPage();
        });
    }

    new RussianToolsSidePanel();
});
