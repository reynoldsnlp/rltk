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
     * Determines if a token should be highlighted/processed based on filters.
     * Default behavior: only highlight tokens that pass both topic and sub-filters.
     * @param {Object} cohort - The morphological analysis cohort for the token.
     * @param {number} cohortIndex - The index of the cohort in the text.
     */
    shouldHighlightToken(cohort, cohortIndex) {
        const topicFilterFunc = window.FilterFuncs[this.topic];
        const subfilterFunc = window.SubFilterFuncs[this.filter];

        return cohort.rs &&
               topicFilterFunc && topicFilterFunc(cohort) &&
               subfilterFunc && subfilterFunc(cohort);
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
        const element = this.enhanceFunc(originalText, cohort, cohortIndex, isCorrect);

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
        const topicFilterFunc = window.FilterFuncs[this.topic];
        const subfilterFunc = window.SubFilterFuncs[this.filter];

        return cohort.rs &&
               topicFilterFunc && topicFilterFunc(cohort) &&
               subfilterFunc && subfilterFunc(cohort);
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
    }

    /**
     * Determines if a token should be a target for the activity.
     * Uses TokenSelector to space out targets appropriately.
     */
    shouldHighlightToken(cohort, cohortIndex) {
        const topicFilterFunc = window.FilterFuncs[this.topic];
        const subfilterFunc = window.SubFilterFuncs[this.filter];

        const base = cohort.rs &&
               topicFilterFunc && topicFilterFunc(cohort) &&
               subfilterFunc && subfilterFunc(cohort);

        if (!base) {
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
            case 'multiple-choice':
                return new TargetedActivity(selections);
            case 'hover':
                // Hover is a non-density variant that applies to all tokens
                return new BaseActivity(selections);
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
