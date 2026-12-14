// Grammar highlighter sub-tab. Extends RussianToolsSidePanel (sidepanel.js).
Object.assign(RussianToolsSidePanel.prototype, {
    syncGrammarHighlighterStateFromUI() {
        const buttons = document.querySelectorAll('.tag-toggle');
        const activeTags = buttons.length
            ? Array.from(document.querySelectorAll('.tag-toggle.active')).map(btn => btn.dataset.tag)
            : (this.grammarHighlighterState?.activeTags || []);
        const ignoreAmbiguityCheckbox = document.getElementById('ignore-ambiguity');
        const ignoreAmbiguity = ignoreAmbiguityCheckbox ? ignoreAmbiguityCheckbox.checked : (this.grammarHighlighterState?.ignoreAmbiguity || false);
        const highlightAmbiguityCheckbox = document.getElementById('highlight-ambiguity');
        const highlightAmbiguity = highlightAmbiguityCheckbox ? highlightAmbiguityCheckbox.checked : (this.grammarHighlighterState?.highlightAmbiguity || false);
        this.grammarHighlighterState = { activeTags, ignoreAmbiguity, highlightAmbiguity };
        return this.grammarHighlighterState;
    },

    async applyGrammarHighlighterState(value) {
        const next = value || { activeTags: [], ignoreAmbiguity: false, highlightAmbiguity: false };
        this.grammarHighlighterState = {
            activeTags: Array.isArray(next.activeTags) ? next.activeTags : [],
            ignoreAmbiguity: !!next.ignoreAmbiguity,
            highlightAmbiguity: !!next.highlightAmbiguity
        };

        const ignoreAmbiguityCheckbox = document.getElementById('ignore-ambiguity');
        if (ignoreAmbiguityCheckbox) {
            ignoreAmbiguityCheckbox.checked = this.grammarHighlighterState.ignoreAmbiguity;
        }
        const highlightAmbiguityCheckbox = document.getElementById('highlight-ambiguity');
        if (highlightAmbiguityCheckbox) {
            highlightAmbiguityCheckbox.checked = this.grammarHighlighterState.highlightAmbiguity;
        }

        if (document.getElementById('grammar-highlighter-filters')) {
            this.initializeGrammarHighlighterUI();
        }

        const buttons = document.querySelectorAll('.tag-toggle');
        buttons.forEach(btn => {
            const isActive = this.grammarHighlighterState.activeTags.includes(btn.dataset.tag);
            btn.classList.toggle('active', isActive);
        });

        if (this.currentTab === 'reading-tutor') {
            this.updateGrammarHighlighterHighlighting();
        }
    },

    initializeGrammarHighlighterUI() {
        const container = document.getElementById('grammar-highlighter-filters');
        if (!container || container.children.length > 0) return; // Already initialized

        const createTagButton = (tagObj, category) => {
            const button = document.createElement('button');
            button.textContent = tagObj.label;
            button.className = 'tag-toggle';
            button.dataset.category = category;
            button.dataset.tag = tagObj.tag;

            button.onclick = () => {
                button.classList.toggle('active');
                this.updateGrammarHighlighterHighlighting();
                this.syncGrammarHighlighterStateFromUI();
                this.saveTabState();
            };

            return button;
        };

        const grid = document.createElement('div');
        grid.className = 'grammar-highlighter-grid';
        container.appendChild(grid);

        const appendHeader = (text) => {
            const header = document.createElement('h4');
            header.textContent = text;
            header.className = 'grammar-grid-header';
            grid.appendChild(header);
        };

        const appendCell = (node, options = {}) => {
            const cell = document.createElement('div');
            cell.className = 'grammar-grid-cell';
            if (options.divider) {
                cell.classList.add('grammar-grid-divider');
            }
            if (options.spacer) {
                cell.classList.add('grammar-grid-spacer');
            }
            if (node) {
                cell.appendChild(node);
            }
            grid.appendChild(cell);
        };

        const appendRow = (category, rowTags, options = {}) => {
            rowTags.forEach((tagObj, index) => {
                const divider = options.dividers && index < 2;
                if (tagObj) {
                    const button = createTagButton(tagObj, tagObj.category || category);
                    appendCell(button, { divider });
                } else {
                    appendCell(null, { divider, spacer: true });
                }
            });
        };

        const appendRowWise = (category, tags, options = {}) => {
            for (let i = 0; i < tags.length; i += 3) {
                const rowTags = tags.slice(i, i + 3);
                while (rowTags.length < 3) {
                    rowTags.push(null);
                }
                appendRow(category, rowTags, options);
            }
        };

        const appendColumnGroup = (category, columns, options = {}) => {
            const maxRows = Math.max(...columns.map(col => col.length));
            for (let row = 0; row < maxRows; row++) {
                const rowTags = columns.map(col => col[row] || null);
                appendRow(category, rowTags, options);
            }
        };

        const appendHeaderRow = (headers, options = {}) => {
            headers.forEach((text, index) => {
                const divider = options.dividers && index < 2;
                const header = document.createElement('h4');
                header.textContent = text;
                header.className = 'grammar-grid-subheader';
                appendCell(header, { divider });
            });
        };

        appendHeader('Part of Speech');
        appendColumnGroup('Part of Speech', [
            [
                { tag: 'N', label: 'Noun' },
                { tag: 'V', label: 'Verb' },
                { tag: 'A', label: 'Adjective' },
                { tag: 'Adv', label: 'Adverb' },
                { tag: 'Pron', label: 'Pronoun' }
            ],
            [
                { tag: 'Num', label: 'Numeral' },
                { tag: 'Det', label: 'Determiner' },
                { tag: 'Pr', label: 'Preposition' },
                { tag: 'CC', label: 'Coord. Conj.' },
                { tag: 'CS', label: 'Subord. Conj.' }
            ],
            [
                { tag: 'Interj', label: 'Interjection' },
                { tag: 'Pcle', label: 'Particle' },
                { tag: 'Paren', label: 'Parenthetical' }
            ]
        ]);

        appendHeader('Case');
        appendColumnGroup('Case', [
            [
                { tag: 'Nom', label: 'Nominative' },
                { tag: 'Acc', label: 'Accusative' },
                { tag: 'Gen', label: 'Genitive' }
            ],
            [
                { tag: 'Loc', label: 'Prepositional' },
                { tag: 'Dat', label: 'Dative' },
                { tag: 'Ins', label: 'Instrumental' }
            ],
            [
                { tag: 'Loc2', label: 'Locative' },
                { tag: 'Gen2', label: 'Genitive 2' }
            ]
        ]);

        appendHeaderRow(['Gender', 'Number', 'Animacy'], { dividers: true });
        appendColumnGroup(null, [
            [
                { tag: 'Msc', label: 'Masculine', category: 'Gender' },
                { tag: 'Fem', label: 'Feminine', category: 'Gender' },
                { tag: 'Neu', label: 'Neuter', category: 'Gender' }
            ],
            [
                { tag: 'Sg', label: 'Singular', category: 'Number' },
                { tag: 'Pl', label: 'Plural', category: 'Number' }
            ],
            [
                { tag: 'Anim', label: 'Animate', category: 'Animacy' },
                { tag: 'Inan', label: 'Inanimate', category: 'Animacy' }
            ]
        ], { dividers: true });

        appendHeader('Pronouns');
        appendRowWise('Pronouns', [
            { tag: 'Pers', label: 'Personal' },
            { tag: 'Refl', label: 'Reflexive' },
            { tag: 'Dem', label: 'Demonstrative' },
            { tag: 'Pos', label: 'Possessive' },
            { tag: 'Interr', label: 'Interrogative' },
            { tag: 'Rel', label: 'Relative' },
            { tag: 'Neg', label: 'Negative' },
            { tag: 'Indef', label: 'Indefinite' }
        ]);

        appendHeader('Adjectives');
        appendRowWise('Adjectives', [
            { tag: 'Cmpar', label: 'Comparative' },
            { tag: 'Pred', label: 'Short Form' }
        ]);

        appendHeader('Person');
        appendColumnGroup('Person', [
            [
                { tag: 'Sg1', label: '1Sg' },
                { tag: 'Sg2', label: '2Sg' },
                { tag: 'Sg3', label: '3Sg' }
            ],
            [
                { tag: 'Pl1', label: '1Pl' },
                { tag: 'Pl2', label: '2Pl' },
                { tag: 'Pl3', label: '3Pl' }
            ],
            []
        ]);

        appendHeader('Verb Form');
        appendRowWise('Verb Form', [
            { tag: 'Inf', label: 'Infinitive' },
            { tag: 'Imp', label: 'Imperative' },
            { tag: 'Pass', label: 'Passive Voice' }
        ]);

        appendHeader('Participles');
        appendColumnGroup('Verb Form', [
            [
                { tag: 'PrsAct', label: 'Pres. Act.' },
                { tag: 'PstAct', label: 'Past Act.' }
            ],
            [
                { tag: 'PrsPss', label: 'Pres. Pass.' },
                { tag: 'PstPss', label: 'Past Pass.' }
            ],
            []
        ]);

        appendHeader('Tense');
        appendRowWise('Tense', [
            { tag: 'Pst', label: 'Past' },
            { tag: 'Prs', label: 'Present' },
            { tag: 'Fut', label: 'Future' }
        ]);

        appendHeader('Aspect');
        appendRowWise('Aspect', [
            { tag: 'Impf', label: 'Imperfective' },
            { tag: 'Perf', label: 'Perfective' }
        ]);
    },

    /**
     * Injects the page highlight styles: tag highlights while the Grammar highlighter
     * sub-tab is showing, plus the dev-only ambiguity underline on every sub-tab.
     */
    async updateGrammarHighlighterHighlighting() {
        const activeButtons = this.lastReadingTutorSubTab === 'grammar-highlighter'
            ? document.querySelectorAll('.tag-toggle.active')
            : [];
        const ignoreAmbiguity = document.getElementById('ignore-ambiguity').checked;

        // Build CSS selector with AND logic for all selected tags
        const tagSelectors = [];
        activeButtons.forEach(btn => {
            const tag = btn.dataset.tag;
            const selectors = [`.rltk-tag-${tag}`];
            if (!ignoreAmbiguity) {
                selectors.push(`.rltk-tag-${tag}-tentative`);
            }
            tagSelectors.push(`:is(${selectors.join(', ')})`);
        });

        let css = '';
        if (tagSelectors.length > 0) {
            const fullSelector = tagSelectors.join('');
            css = `${fullSelector} { background-color: rgba(255, 255, 0, 0.3); border-bottom: 2px solid #ffc107; }`;
        }
        if (this.devMode && document.getElementById('highlight-ambiguity')?.checked) {
            css += '.rltk-ambiguous { text-decoration: underline dotted #dc3545 2px; text-underline-offset: 3px; }';
        }

        const targetTabId = await this.getTargetTabId();
        if (targetTabId) {
            chrome.tabs.sendMessage(targetTabId, {
                action: 'update_grammar_highlighter_styles',
                css: css
            });
        }
    },
});
