'use strict';
// Analysis warning banner and its details modal. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    inferAnalysisWarningType(message, explicitType) {
        if (explicitType) return explicitType;
        const lower = String(message || '').toLowerCase();
        if (lower.includes('cg3') || lower.includes('disambiguation')) return 'cg3';
        if (lower.includes('hfst') || lower.includes('tokenization')) return 'hfst';
        return 'pipeline';
    },

    normalizeAnalysisWarning(details = {}, sender) {
        const message = details.message || details.errorMessage || 'Analysis failed.';
        const type = this.inferAnalysisWarningType(message, details.errorType || details.type);
        return {
            errorType: type,
            stage: details.stage || 'morphological analysis',
            message,
            sourceUrl: details.sourceUrl || sender?.tab?.url || 'unknown',
            timestamp: details.timestamp || new Date().toISOString()
        };
    },

    buildAnalysisWarningSummary(details) {
        if (details.errorType === 'cg3') {
            return 'We couldn’t finish disambiguating the text. Some words may show all possible readings for parts of the page.';
        }
        return 'We couldn’t finish analyzing the text. Some features may be missing.';
    },

    buildAnalysisWarningDetail(details) {
        const parts = [];
        if (details.stage) parts.push(`Stage: ${details.stage}`);
        if (details.message) parts.push(`Error: ${details.message}`);
        return parts.join(' ');
    },

    buildAnalysisWarningMailto(details) {
        const subject = 'RLTK analysis error';
        const bodyLines = [
            'RLTK analysis error report',
            '',
            `URL: ${details.sourceUrl || 'unknown'}`,
            `Error type: ${details.errorType || 'unknown'}`,
            `Stage: ${details.stage || 'unknown'}`,
            `Error message: ${details.message || 'unknown'}`,
            `Time: ${details.timestamp || new Date().toISOString()}`,
            '',
            'Notes:'
        ];
        const body = bodyLines.join('\n');
        return `mailto:robert_reynolds@byu.edu?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    },

    updateAnalysisWarningUI() {
        const warningButton = document.getElementById('reading-tutor-analysis-warning');
        if (!warningButton) return;

        if (this.analysisWarning) {
            warningButton.style.display = 'inline-flex';
        } else {
            warningButton.style.display = 'none';
        }

        const summary = document.getElementById('analysis-error-summary');
        const detail = document.getElementById('analysis-error-detail');
        const email = document.getElementById('analysis-error-email');

        if (this.analysisWarning) {
            if (summary) summary.textContent = this.buildAnalysisWarningSummary(this.analysisWarning);
            if (detail) detail.textContent = this.buildAnalysisWarningDetail(this.analysisWarning);
            if (email) email.href = this.buildAnalysisWarningMailto(this.analysisWarning);
        }
    },

    setAnalysisWarning(details, sender) {
        this.analysisWarning = this.normalizeAnalysisWarning(details, sender);
        this.updateAnalysisWarningUI();
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    },

    clearAnalysisWarning() {
        if (!this.analysisWarning) return;
        this.analysisWarning = null;
        this.updateAnalysisWarningUI();
        if (!this.isApplyingTabState) {
            this.saveTabState();
        }
    },

    showAnalysisWarningModal() {
        const modal = document.getElementById('analysis-error-modal');
        if (modal) modal.style.display = 'flex';
    },

    hideAnalysisWarningModal() {
        const modal = document.getElementById('analysis-error-modal');
        if (modal) modal.style.display = 'none';
    },
});
