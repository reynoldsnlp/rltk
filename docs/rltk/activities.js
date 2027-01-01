/**
 * Activity Logic for RLTK Extension
 *
 * This file defines the classes that handle the logic for different types of language learning activities.
 * It includes:
 * 1. BaseActivity: Common logic for all activities (filtering, enhancement).
 * 2. ClickActivity: Logic for "click-to-identify" activities.
 * 3. TargetedActivity: Logic for activities that target specific tokens (Multiple Choice, Cloze).
 *    Their items are built by RLTKUtils.mcItem and RLTKUtils.clozeItem (utils/misc.js).
 * 4. Activity Factory: Creates activity instances based on user selection.
 */

if (typeof window !== 'undefined' && window.__rltkActivitiesLoaded) {
    console.warn('RLTK activities already loaded; skipping duplicate injection.');
} else {
    if (typeof window !== 'undefined') {
        window.__rltkActivitiesLoaded = true;
    }

/**
 * Base Activity Class
 * Handles the core logic for language learning activities
 */
class BaseActivity {
    constructor(selections) {
        this.topic = selections.topic;
        this.filter = selections.filter;
        this.activity = selections.activity;
        this.enhanceFunc = this.getEnhanceFunc();
    }

    /**
     * Retrieves the specific enhancement function for the selected topic and activity.
     * These functions are defined in the topic-specific files.
     */
    getEnhanceFunc() {
        const enhanceFuncName = `${this.topic}-${this.activity}`;
        const enhanceFunc = window.EnhanceFuncs[enhanceFuncName];

        if (!enhanceFunc) {
            throw new Error(`Enhancement function ${enhanceFuncName} not found`);
        }

        return enhanceFunc;
    }

    /**
     * Prepare the activity by loading necessary resources.
     * Checks for a topic-specific initialization function.
     */
    async prepare() {
        if (window.TopicInitFuncs && window.TopicInitFuncs[this.topic]) {
            await window.TopicInitFuncs[this.topic]();
        }
    }

    /**
     * Before a batch is highlighted: lets the topic fetch what its synchronous
     * filters need for these cohorts (e.g. only their lemmas' entries of a map).
     */
    async prepareBatch(cohorts) {
        const prepare = window.TopicBatchFuncs && window.TopicBatchFuncs[this.topic];
        if (!prepare) return;
        try {
            await prepare(cohorts);
        } catch (e) {
            console.error(`[RLTK] Failed to prepare a batch for ${this.topic}:`, e);
        }
    }

    /**
     * Whether a token passes both the topic filter and the sub-filter.
     * A sub-filter without a registered function (the side panel's filter menu
     * values: gender, number, aspect, tense, participle type) is a tag name:
     * some reading must have that tag.
     * @param {Object} cohort - The morphological analysis cohort for the token.
     */
    matchesFilters(cohort) {
        const topicFilterFunc = window.FilterFuncs[this.topic];
        const subfilterFunc = window.SubFilterFuncs[this.filter] ||
            (c => c.rs.some(r => r.ts && r.ts.includes(this.filter)));

        return cohort.rs &&
               topicFilterFunc && topicFilterFunc(cohort) &&
               subfilterFunc(cohort);
    }

    /**
     * Determines if a token should be highlighted/processed based on filters.
     * Default behavior: only highlight tokens that pass both topic and sub-filters.
     * @param {Object} cohort - The morphological analysis cohort for the token.
     * @param {number} cohortIndex - The index of the cohort in the text.
     */
    shouldHighlightToken(cohort, cohortIndex) {
        return this.matchesFilters(cohort);
    }

    /**
     * Determines if a token is "correct" according to the activity rules.
     * Default behavior: correctness is same as highlighting criteria.
     */
    isTokenCorrect(cohort, cohortIndex) {
        return this.shouldHighlightToken(cohort, cohortIndex);
    }

    /**
     * Creates the enhanced DOM element (span) for a token.
     * @param {string} originalText - The original text of the token.
     * @param {Object} cohort - The morphological analysis cohort.
     * @param {number} cohortIndex - The index of the cohort.
     */
    createSpan(originalText, cohort, cohortIndex) {
        const isCorrect = this.isTokenCorrect(cohort, cohortIndex);
        const element = this.enhanceFunc(originalText, cohort, cohortIndex, isCorrect, this.mcOptions?.get(cohort));

        // Store original text for restoration
        if (element && element.nodeType === Node.ELEMENT_NODE) {
            element.dataset.originalText = originalText;
        }

        return element;
    }
}

/**
 * Click Activity Class
 * Highlights all word tokens but only marks correct ones based on filters.
 * Used for "Click on all [Grammar Feature]" activities.
 */
class ClickActivity extends BaseActivity {
    // Click activities highlight ALL word tokens to allow user selection
    shouldHighlightToken(cohort) {
        return cohort.w !== undefined && cohort.rs; // Only word cohorts with readings
    }

    // But correctness is based on the selected filters (the target grammar feature)
    isTokenCorrect(cohort) {
        return this.matchesFilters(cohort);
    }
}

/**
 * Targeted Activity Class
 * Base class for activities that select specific target tokens (like MC and Cloze)
 * Handles stateful token selection to ensure consistency between highlighting and rendering
 */
class TargetedActivity extends BaseActivity {
    constructor(selections) {
        super(selections);
        this.selectedCohorts = new Set();
        // Multiple choice: the topic's options for each word that has at least
        // two, built before the batch is highlighted. Only those words are
        // targets, so a word whose analysis failed or that lacks distractors
        // doesn't use up a target's place.
        this.buildOptions = this.activity === 'mc' && window.McOptionFuncs[this.topic];
        this.mcOptions = new WeakMap();
    }

    async prepareBatch(cohorts) {
        await super.prepareBatch(cohorts);
        if (!this.buildOptions) return;
        await Promise.all(cohorts.filter(c => c.w && this.matchesFilters(c)).map(async cohort => {
            try {
                const options = window.RLTKUtils.uniqueOptions(await this.buildOptions(cohort.w, cohort) || []);
                if (options.length >= 2) this.mcOptions.set(cohort, options);
            } catch (e) {
                console.error(`[RLTK] Failed to build options for ${cohort.w}:`, e);
            }
        }));
    }

    /**
     * Determines if a token should be a target for the activity.
     * Uses TokenSelector to space out targets appropriately.
     */
    shouldHighlightToken(cohort, cohortIndex) {
        if (!this.matchesFilters(cohort) || (this.buildOptions && !this.mcOptions.has(cohort))) {
            return false;
        }

        const selected = window.RLTKUtils.TokenSelector.shouldSelectToken(cohortIndex);
        if (selected) {
            this.selectedCohorts.add(cohortIndex);
        }
        return selected;
    }

    isTokenCorrect(cohort, cohortIndex) {
        return this.selectedCohorts.has(cohortIndex);
    }
}

/**
 * Activity Factory
 * Creates the appropriate activity instance based on selections
 */
class ActivityFactory {
    static createActivity(selections) {
        // Validate required selections
        if (!selections.topic || !selections.activity) {
            throw new Error('Missing required selections: topic and activity are required');
        }

        switch (selections.activity) {
            case 'click':
            case 'explore':
                return new ClickActivity(selections);
            case 'cloze':
            case 'mc':
                return new TargetedActivity(selections);
            case 'color':
            default:
                return new BaseActivity(selections);
        }
    }
}

// Make classes available globally
window.BaseActivity = BaseActivity;
window.ClickActivity = ClickActivity;
window.TargetedActivity = TargetedActivity;
window.ActivityFactory = ActivityFactory;
}
