'use strict';
// Reading activities: topic/filter/activity menus, density, and the roots summary. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    async applyDensityValue(value) {
        const slider = document.getElementById('density-slider');
        if (!slider) return;
        const minDistance = Math.max(0, Math.min(10, Math.round(Number(value) || 0)));
        slider.value = String(minDistance);
        this.updateDensityDisplay(minDistance);
        this.lastSavedMinDistance = minDistance;
        await this.pushMinDistanceToContent(minDistance);
    },

    async loadDensitySetting() {
        const slider = document.getElementById('density-slider');
        if (!slider) return;

        // Unsaved values are null/undefined; Number(null) would be 0, not the default.
        const isSaved = (v) => v !== undefined && v !== null && v !== '' && !Number.isNaN(Number(v));
        let minDistance = this.defaultMinDistance;

        try {
            const stored = (await chrome.storage.local.get(this.minDistanceKey))[this.minDistanceKey];
            if (isSaved(stored)) minDistance = Number(stored);
        } catch (e) {
            // Keep the default.
        }

        const bounded = Math.max(0, Math.min(10, Math.round(minDistance)));
        slider.value = String(bounded);
        this.lastSavedMinDistance = bounded;
        this.updateDensityDisplay(bounded);
        await this.persistMinDistance(bounded);
    },

    updateDensityDisplay(minDistance) {
        const display = document.getElementById('density-display');
        if (!display) return;

        const label = minDistance <= 0 ? 'Every token' : `Every ~${minDistance} tokens`;
        display.textContent = label;
    },

    async persistMinDistance(minDistance) {
        await chrome.storage.local.set({ [this.minDistanceKey]: minDistance });
    },

    toggleDensitySection(activityValue) {
        const section = document.getElementById('density-section');
        if (!section) return;

        const activity = activityValue || document.getElementById('activity-menu')?.value;
        const shouldShow = activity === 'mc' || activity === 'cloze';
        section.style.display = shouldShow ? 'block' : 'none';
    },

    async pushMinDistanceToContent(minDistance) {
        const targetTabId = await this.getTargetTabId();
        if (targetTabId) {
            await this.quietSend(targetTabId, { action: 'set_token_selector_min_distance', value: minDistance });
        }
    },

    async onDensityChange(value) {
        const minDistance = Math.max(0, Math.min(10, Math.round(Number(value) || 0)));
        this.updateDensityDisplay(minDistance);
        this.lastSavedMinDistance = minDistance;

        await this.persistMinDistance(minDistance);
        await this.pushMinDistanceToContent(minDistance);

        if (this.pageEnhanced && !this.isProcessing) {
            await this.enhancePage();
        }

        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    },

    onTopicChange(topic) {
        this.checkForFilters(topic);
        this.updateActivities(topic);
        this.toggleEnhanceButton();
        this.toggleDensitySection();
        this.updateWordStressNoteVisibility(topic);
        this.updateRootsSummaryVisibility(topic);
    },

    updateWordStressNoteVisibility(topic, activity) {
        const stressNote = document.getElementById('word-stress-note');
        if (!stressNote) return;

        const currentTopic = topic ?? document.getElementById('topic-menu')?.value;
        const currentActivity = activity ?? document.getElementById('activity-menu')?.value;

        const shouldShow = currentTopic === 'word-stress' && (currentActivity === 'color' || currentActivity === 'hover' || currentActivity === 'click');
        stressNote.style.display = shouldShow ? 'block' : 'none';
    },

    updateRootsSummaryVisibility(topic, activity) {
        const section = document.getElementById('roots-summary-section');
        if (!section) return;

        const currentTopic = topic ?? document.getElementById('topic-menu')?.value;
        const currentActivity = activity ?? document.getElementById('activity-menu')?.value;
        const shouldShow = currentTopic === 'roots' && currentActivity === 'color' && Array.isArray(this.lastRootsSummary);
        section.style.display = shouldShow ? 'block' : 'none';
    },

    clearRootsSummary() {
        this.lastRootsSummary = null;
        const section = document.getElementById('roots-summary-section');
        if (!section) return;
        const tbody = section.querySelector('tbody');
        if (tbody) tbody.innerHTML = '';
        section.style.display = 'none';
    },

    renderRootsSummary(summary) {
        this.lastRootsSummary = Array.isArray(summary) ? summary : [];
        const section = document.getElementById('roots-summary-section');
        if (!section) return;

        const tbody = section.querySelector('tbody');
        if (!tbody) return;
        tbody.innerHTML = '';

        this.lastRootsSummary.forEach(entry => {
            const row = document.createElement('tr');

            const rootCell = document.createElement('td');
            const rootLabel = document.createElement('div');
            rootLabel.textContent = `${entry.definition} (${entry.count})`;
            rootCell.appendChild(rootLabel);

            const lemmaCell = document.createElement('td');
            lemmaCell.textContent = (entry.lemmas || []).join(', ');

            row.appendChild(rootCell);
            row.appendChild(lemmaCell);
            tbody.appendChild(row);
        });

        this.updateRootsSummaryVisibility();
    },

    checkForFilters(topic) {
        const filterMenu = document.getElementById('filter-menu');
        const filterSection = document.getElementById('filter-section');

        // Clear existing filter options
        filterMenu.innerHTML = '<option value="all">No filter</option><option value="unselected">Select filter...</option>';
        filterSection.style.display = 'none';

        // Russian topic filters based on JSON files
        const topicFilters = {
            'participles': [
                { id: 'present-active', val: 'PrsAct', text: 'Present Active' },
                { id: 'present-passive', val: 'PrsPss', text: 'Present Passive' },
                { id: 'past-active', val: 'PstAct', text: 'Past Active' },
                { id: 'past-passive', val: 'PstPss', text: 'Past Passive' }
            ],
            'verb-tense': [
                { id: 'past', val: 'Pst', text: 'Past' },
                { id: 'present', val: 'Prs', text: 'Present' },
                { id: 'future', val: 'Fut', text: 'Future' }
            ],
            'verbs': [
                { id: 'imperfective', val: 'Impf', text: 'Imperfective' },
                { id: 'perfective', val: 'Perf', text: 'Perfective' }
            ],
            'verb-aspect-pairs': [
                { id: 'imperfective', val: 'Impf', text: 'Imperfective' },
                { id: 'perfective', val: 'Perf', text: 'Perfective' }
            ],
            'nouns': [
                { id: 'Sg', val: 'Sg', text: 'Singular' },
                { id: 'Pl', val: 'Pl', text: 'Plural' }
            ],
            'adjectives': [
                { id: 'Fem', val: 'Fem', text: 'Feminine' },
                { id: 'Msc', val: 'Msc', text: 'Masculine' },
                { id: 'Neu', val: 'Neu', text: 'Neuter' },
                { id: 'MFN', val: 'MFN', text: 'All genders' }
            ],
            'gerunds': [
                { id: 'present-active', val: 'PrsAct', text: 'Present' },
                { id: 'past-active', val: 'PstAct', text: 'Past' }
            ]
        };

        if (topicFilters[topic]) {
            this.addFilterOptions(topicFilters[topic]);
            filterSection.style.display = 'block';
        }
    },

    addFilterOptions(filters) {
        const filterMenu = document.getElementById('filter-menu');

        filters.forEach(filter => {
            const option = document.createElement('option');
            option.id = filter.id;
            option.value = filter.val;
            option.textContent = filter.text;
            filterMenu.appendChild(option);
        });
    },

    updateActivities(topic) {
        const activityMenu = document.getElementById('activity-menu');
        const activitySection = activityMenu.closest('.panel-section');

        activityMenu.innerHTML = '<option value="unselected">Pick an Activity</option>';

        if (topic !== 'unselected') {
            const activities = this.getRussianActivities(topic);
            activities.forEach(activity => {
                const option = document.createElement('option');
                option.value = activity.val;
                option.textContent = activity.text;
                activityMenu.appendChild(option);
            });
            activitySection.style.display = 'block';
        } else {
            activitySection.style.display = 'none';
        }

        this.toggleDensitySection();
    },

    getRussianActivities(topic) {
        const activities = {
            'adjectives': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'gerunds': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'nouns': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'participles': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'phonetics': [
                { val: 'color', text: 'Show Phonetics' },
                { val: 'click', text: 'Hover' },
                { val: 'mc', text: 'Multiple Choice' }
            ],
            'prepositions': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'roots': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'mc', text: 'Multiple Choice' }
            ],
            'verb-aspect-pairs': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'verb-tense': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'verbs': [
                { val: 'color', text: 'Highlight / Color' },
                { val: 'click', text: 'Click to identify' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'cloze', text: 'Fill in the blanks' }
            ],
            'word-stress': [
                { val: 'color', text: 'Mark Stress' },
                { val: 'click', text: 'Click on stressed vowels' },
                { val: 'mc', text: 'Multiple Choice' },
                { val: 'hover', text: 'Hover' }
            ]
        };

        return activities[topic] || [];
    },

    toggleEnhanceButton() {
        const enhanceButton = document.getElementById('enhance-button');
        const filterMenu = document.getElementById('filter-menu');
        const activityMenu = document.getElementById('activity-menu');

        const filterSelected = filterMenu.value !== 'unselected';
        const activitySelected = activityMenu.value !== 'unselected';

        enhanceButton.disabled = !(filterSelected && activitySelected);
    },

    applySelections(topic, filter, activity) {
        if (topic) {
            document.getElementById('topic-menu').value = topic;
            this.onTopicChange(topic);
        }

        if (filter) {
            // Ensure options are populated first (handled by onTopicChange)
            // But we need to wait for DOM update or just set it?
            // onTopicChange is synchronous in DOM manipulation, so it should be fine.
            const filterMenu = document.getElementById('filter-menu');
            // Check if the value exists in the options
            if ([...filterMenu.options].some(o => o.value === filter)) {
                filterMenu.value = filter;
            }
        }

        if (activity) {
            const activityMenu = document.getElementById('activity-menu');
            if ([...activityMenu.options].some(o => o.value === activity)) {
                activityMenu.value = activity;
            }
        }

        this.toggleDensitySection(activity);
        this.toggleEnhanceButton();
        this.updateWordStressNoteVisibility(topic, activity);
    },

    async loadStoredSettings() {
        try {
            const items = await new Promise((resolve, reject) => {
                chrome.storage.local.get(['topic', 'filter', 'activity'], (result) => {
                    if (chrome.runtime.lastError) {
                        reject(chrome.runtime.lastError);
                        return;
                    }
                    resolve(result || {});
                });
            });

            // Apply global settings as default
            this.applySelections(items.topic, items.filter, items.activity);
        } catch (error) {
            console.error('Error accessing storage:', error);
        }
    },
});
