/**
 * Token Selector Utility for RLTK Extension
 *
 * This utility manages the selection of tokens for targeted activities (like Cloze tests).
 * It ensures that selected tokens are spaced out appropriately to avoid overwhelming the user
 * and to provide a balanced exercise.
 * It supports:
 * 1. A configurable minimum distance between selected tokens.
 * 2. Following the saved setting (the side panel saves it in chrome.storage.local).
 */

(function() {
	'use strict';

	// Create global namespace if missing
	window.RLTKUtils = window.RLTKUtils || {};

	// Storage key (shared with the side panel), and the default until it loads
	const STORAGE_KEY = 'rltk_token_selector_minDistance';
	const DEFAULT_MIN_DISTANCE = 5;

	/**
	 * TokenSelector implementation
	 * Manages the state of token selection (last selected index, minimum distance).
	 */
	const TokenSelector = {
		lastSelectedIndex: -1,
		minDistance: DEFAULT_MIN_DISTANCE,

		/**
		 * Determines if a token at the given index should be selected.
		 * Enforces a deterministic minimum distance between selections.
		 * @param {number} cohortIndex - The index of the current token.
		 * @returns {boolean} True if the token should be selected.
		 */
		shouldSelectToken(cohortIndex) {
			// Always select the first eligible token
			if (this.lastSelectedIndex === -1) {
				this.lastSelectedIndex = cohortIndex;
				return true;
			}

			// If spacing is zero, select everything
			if (this.minDistance <= 0) {
				this.lastSelectedIndex = cohortIndex;
				return true;
			}

			const distance = cohortIndex - this.lastSelectedIndex;
			if (distance >= this.minDistance) {
				this.lastSelectedIndex = cohortIndex;
				return true;
			}

			return false;
		},

		/**
		 * Resets the selection state (e.g., for a new paragraph or document).
		 */
		reset() {
			this.lastSelectedIndex = -1;
		},

		// The side panel pushes its value here (and saves it itself)
		setMinDistance(n) {
			this.minDistance = Math.max(0, Math.round(n));
		}
	};

	// Expose
	window.RLTKUtils.TokenSelector = TokenSelector;

	// Follow the saved value
	chrome.storage.local.get([STORAGE_KEY], (res) => {
		const val = res && res[STORAGE_KEY];
		if (val !== undefined && val !== null) {
			TokenSelector.setMinDistance(Number(val));
		}
	});

	chrome.storage.onChanged.addListener((changes, areaName) => {
		if (areaName !== 'local') return;
		if (changes[STORAGE_KEY] && changes[STORAGE_KEY].newValue !== undefined) {
			TokenSelector.setMinDistance(Number(changes[STORAGE_KEY].newValue));
		}
	});
})();
