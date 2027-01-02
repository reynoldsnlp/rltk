'use strict';
// Per-tab state: the handler registry and capture/apply/save/load. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    registerTabState(key, { capture, apply, defaultValue, order = 100 }) {
        this.tabStateHandlers.push({ key, capture, apply, defaultValue, order });
        this.tabStateHandlers.sort((a, b) => a.order - b.order);
    },

    registerDefaultTabStateHandlers() {
        if (this.tabStateHandlersInitialized) return;
        this.tabStateHandlersInitialized = true;

        // Add new tab-scoped UI state slices here to keep per-tab behavior consistent.
        this.registerTabState('readingTutor', {
            order: 10,
            capture: () => ({
                data: this.lastReadingTutorSelectionData || null,
                index: this.lastReadingTutorSelectionIndex ?? null,
                hash: this.lastReadingTutorSelectionHash || null,
                restoreHash: this.readingTutorRestoreHash || null,
                validationHash: this.readingTutorValidationHash || null,
                instructionsDismissed: this.readingTutorInstructionsDismissed || false
            }),
            apply: (value) => {
                const next = value || {};
                this.lastReadingTutorSelectionData = next.data || null;
                this.lastReadingTutorSelectionIndex = next.index ?? null;
                this.lastReadingTutorSelectionHash = next.hash || null;
                this.readingTutorRestoreHash = next.restoreHash || null;
                this.readingTutorValidationHash = next.validationHash || null;
                this.readingTutorInstructionsDismissed = !!next.instructionsDismissed;
            },
            defaultValue: { data: null, index: null, hash: null, restoreHash: null, validationHash: null, instructionsDismissed: false }
        });

        this.registerTabState('access', {
            order: 15,
            capture: () => {
                if (!this.currentTabId) return null;
                const cached = this.tabAccessCache.get(this.currentTabId);
                return cached === undefined ? null : cached;
            },
            apply: (value) => {
                if (!this.currentTabId) return;
                if (value === true || value === false) {
                    this.tabAccessCache.set(this.currentTabId, value);
                } else {
                    this.tabAccessCache.delete(this.currentTabId);
                }
                this.applyCachedAccessState(this.currentTabId);
            },
            defaultValue: null
        });

        this.registerTabState('analysisWarning', {
            order: 18,
            capture: () => this.analysisWarning || null,
            apply: (value) => {
                if (value) {
                    this.analysisWarning = value;
                } else {
                    this.analysisWarning = null;
                }
                this.updateAnalysisWarningUI();
            },
            defaultValue: null
        });

        this.registerTabState('selectionState', {
            order: 25,
            capture: () => ({ hasSelection: !!this.hasSelection }),
            apply: (value) => {
                this.applySelectionState(value && value.hasSelection);
            },
            defaultValue: { hasSelection: false }
        });

        this.registerTabState('readingTutorDirty', {
            order: 26,
            capture: () => ({ dirty: !!this.readingTutorDirty }),
            apply: (value) => {
                this.setReadingTutorDirty(value && value.dirty);
            },
            defaultValue: { dirty: false }
        });

        this.registerTabState('readingTutorBatch', {
            order: 27,
            capture: () => ({
                paused: !!this.readingTutorPaused,
                batchInProgress: !!this.readingTutorBatchInProgress,
                progress: this.readingTutorBatchProgress || null
            }),
            apply: (value) => {
                const next = value || {};
                this.readingTutorPaused = !!next.paused;
                this.readingTutorBatchInProgress = !!next.batchInProgress;
                this.readingTutorBatchProgress = next.progress || null;
                this.updateReadingTutorBatchProgress(this.readingTutorBatchProgress);
                if (this.readingTutorPaused) {
                    this.readingTutorProcessing = false;
                    this.setReadingTutorPaused(true);
                } else if (this.readingTutorBatchInProgress) {
                    this.setReadingTutorProcessing(true);
                } else {
                    this.setReadingTutorPaused(false);
                }
            },
            defaultValue: { paused: false, batchInProgress: false, progress: null }
        });

        this.registerTabState('spanClickOverride', {
            order: 28,
            capture: () => ({ enabled: !!this.spanClickOverride }),
            apply: (value) => {
                const enabled = !!(value && value.enabled);
                this.applySpanClickOverrideState(enabled, { persist: false });
            },
            defaultValue: { enabled: false }
        });

        this.registerTabState('readingTutorStress', {
            order: 29,
            capture: () => ({ mode: this.readingTutorStressMode || 'mark' }),
            apply: (value) => {
                this.setReadingTutorStressMode((value && value.mode) || 'mark');
            },
            defaultValue: { mode: 'mark' }
        });

        this.registerTabState('readingTutorFont', {
            order: 29,
            capture: () => this.readingTutorFont,
            apply: (value) => this.setReadingTutorFont(value),
            defaultValue: 'orig'
        });

        this.registerTabState('ui', {
            order: 20,
            capture: () => ({
                activeTab: this.currentTab || document.querySelector('.tab-button.active')?.dataset.tab || 'reading-tutor',
                readingTutorSubTab: this.lastReadingTutorSubTab || document.querySelector('.sub-tab-button.active')?.dataset.subtab || 'vocabulary'
            }),
            apply: async (value) => {
                const next = value || {};
                this.lastReadingTutorSubTab = next.readingTutorSubTab || 'vocabulary';
                const nextTab = next.activeTab || 'reading-tutor';
                await this.switchTab(nextTab, { persist: false, restoreOnExit: false });
            },
            defaultValue: () => ({
                activeTab: 'reading-tutor',
                readingTutorSubTab: 'vocabulary'
            })
        });

        this.registerTabState('selections', {
            order: 30,
            capture: () => ({
                topic: document.getElementById('topic-menu')?.value,
                filter: document.getElementById('filter-menu')?.value,
                activity: document.getElementById('activity-menu')?.value
            }),
            apply: (value) => {
                if (!value) return;
                this.applySelections(value.topic, value.filter, value.activity);
            },
            defaultValue: () => ({
                topic: document.getElementById('topic-menu')?.value,
                filter: document.getElementById('filter-menu')?.value,
                activity: document.getElementById('activity-menu')?.value
            })
        });

        this.registerTabState('enhancement', {
            order: 35,
            capture: () => ({
                pageEnhanced: !!this.pageEnhanced,
                lastEnhancement: this.lastEnhancement || null
            }),
            apply: (value) => {
                const next = value || {};
                // Only overwrite lastEnhancement if:
                // 1. We have a non-null value from storage, OR
                // 2. lastEnhancement is currently null (safe to apply default)
                // This prevents defaults from overwriting a lastEnhancement that was
                // set during async operations triggered by earlier tab-state handlers.
                if (next.lastEnhancement || this.lastEnhancement === null) {
                    this.lastEnhancement = next.lastEnhancement || null;
                }
                if (next.pageEnhanced) {
                    this.setCompletedState();
                } else {
                    this.setInitialState();
                }
            },
            defaultValue: { pageEnhanced: false, lastEnhancement: null }
        });

        this.registerTabState('density', {
            order: 40,
            capture: () => {
                const slider = document.getElementById('density-slider');
                if (slider) return Number(slider.value);
                return this.lastSavedMinDistance ?? this.defaultMinDistance;
            },
            apply: async (value) => {
                await this.applyDensityValue(value);
            },
            defaultValue: () => this.lastSavedMinDistance ?? this.defaultMinDistance
        });

        this.registerTabState('grammarHighlighter', {
            order: 50,
            capture: () => this.syncGrammarHighlighterStateFromUI(),
            apply: async (value) => {
                await this.applyGrammarHighlighterState(value);
            },
            defaultValue: { activeTags: [], ignoreAmbiguity: false, highlightAmbiguity: false }
        });

        this.registerTabState('writing', {
            order: 60,
            capture: () => ({
                input: this.lastWritingInput || '',
                tokens: this.lastWritingTokens || null,
                selectedErrorIndex: this.lastWritingSelectedErrorIndex ?? null
            }),
            apply: (value) => {
                this.applyWritingState(value);
            },
            defaultValue: { input: '', tokens: null, selectedErrorIndex: null }
        });
    },

    async captureTabState() {
        const state = {};
        for (const handler of this.tabStateHandlers) {
            try {
                state[handler.key] = await handler.capture();
            } catch (e) {
                console.warn(`Failed to capture tab state: ${handler.key}`, e);
            }
        }
        return state;
    },

    async applyTabState(state) {
        this.isApplyingTabState = true;
        try {
            for (const handler of this.tabStateHandlers) {
                const hasValue = state && Object.prototype.hasOwnProperty.call(state, handler.key);
                const rawValue = hasValue ? state[handler.key] : handler.defaultValue;
                const value = typeof rawValue === 'function' ? rawValue() : rawValue;
                await handler.apply(value);
            }
        } finally {
            this.isApplyingTabState = false;
        }
    },

    scheduleTabStateSave(delayMs = 200) {
        if (this.isApplyingTabState) return;
        if (this.saveStateTimer) {
            clearTimeout(this.saveStateTimer);
        }
        this.saveStateTimer = setTimeout(() => {
            this.saveTabState();
        }, delayMs);
    },

    async saveTabState(tabId = null) {
        if (this.isApplyingTabState) return;
        try {
            const targetTabId = tabId || await this.getTargetTabId();
            if (!targetTabId) return;
            const state = await this.captureTabState();

            await chrome.storage.session.set({ [`tabState_${targetTabId}`]: state });

            if (state.selections) {
                await chrome.storage.local.set(state.selections);
            }
        } catch (error) {
            console.error('Error saving tab state:', error);
        }
    },

    async loadTabState(tabId) {
        try {
            const key = `tabState_${tabId}`;
            // The panel still shows the previous tab's state: no saves until applied.
            this.isApplyingTabState = true;
            const result = await chrome.storage.session.get(key);

            if (result[key]) {
                const stored = result[key];
                if (!stored.selections && (stored.topic || stored.filter || stored.activity)) {
                    stored.selections = {
                        topic: stored.topic,
                        filter: stored.filter,
                        activity: stored.activity
                    };
                }
                await this.applyTabState(stored);
            } else {
                // Fallback to last used global settings or defaults
                await this.loadStoredSettings();
                await this.applyTabState({});
                // After applying defaults, save the state so future loads have it
                await this.saveTabState(tabId);
            }
        } catch (error) {
            this.isApplyingTabState = false;
            console.error('Error loading tab state:', error);
        }
    },
});
