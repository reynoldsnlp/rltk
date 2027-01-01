'use strict';
// The "How it works" box under the Reading activities menus: what to do in the
// chosen topic and activity, a tip, and a legend of the colors the page will
// show. Extends RussianToolsSidePanel (sidepanel.js).
//
// Each entry: task (with {f}, the chosen filter, e.g. "plural "), an optional
// noFilterTask for when no filter is chosen, an optional tip, and an optional
// legend. Legend items are [class from content.css, sample word, meaning] or
// [cursor icon, meaning]. How the page responds (HOW) and the right/wrong
// legend come from the activity type; an entry's own `how` replaces them.

const RLTK_RIGHT_WRONG = [['rltk-swatch-right', '', 'right'], ['rltk-swatch-wrong', '', 'wrong']];
const RLTK_STRESS_CURSORS = [['❓', 'pointer: the word has several possible stresses (hover to see them)'], ['🚫', 'pointer: the word’s stress is unknown']];

const RLTK_ACTIVITY_HOW = {
    click: { how: 'Click again to undo.', legend: RLTK_RIGHT_WRONG },
    mc: { how: 'A wrong choice flashes red; try again. A right one turns green.' },
    cloze: { how: 'The box turns green once your answer is right. Press Enter to go to the next blank; Enter on a wrong answer shows the answer for a moment.' },
};

const RLTK_ACTIVITY_GUIDE = {
    adjectives: {
        color: { task: '{f}adjectives are highlighted.', tip: 'Short forms (рад, готов) aren’t included.', legend: [['ʁ-adjective', 'новый', 'adjective']] },
        click: { task: 'Click every {f}adjective.', tip: 'Most end in -ый/-ий/-ой, -ая/-яя, -ое/-ее or -ые/-ие.' },
        mc: { task: 'Pick the adjective in the right case.', tip: 'It matches the noun it describes.' },
        cloze: { task: 'Type the adjective in the right form; the gray hint is its dictionary form.', tip: 'Match the case, gender and number of its noun.' },
    },
    gerunds: {
        color: { task: '{f}verbal adverbs are highlighted.', tip: 'A verbal adverb adds a second action by the same subject: читая “while reading”, прочитав “having read”.', legend: [['ʁ-gerund', 'читая', 'verbal adverb']] },
        click: { task: 'Click every {f}verbal adverb.', tip: 'Present ones end in -я or -а (читая, лёжа); past ones in -в or -вши (прочитав).' },
        cloze: { task: 'Type the verbal adverb; the gray hint is the verb’s infinitive.', tip: 'Present (читая): at the same time as the main verb. Past (прочитав): before it.' },
    },
    nouns: {
        color: { task: '{f}nouns are highlighted.', legend: [['ʁ-noun', 'книга', 'noun']] },
        click: { task: 'Click every {f}noun.', tip: 'Pronouns (он, это) don’t count.' },
        mc: { task: 'Pick the noun in the right case.', tip: 'Look at the preposition or verb before it.' },
        cloze: { task: 'Type the noun in the right case; the gray hint is its dictionary form.', tip: 'The preposition or verb before it tells you the case.' },
    },
    participles: {
        color: { task: '{f}participles are highlighted.', noFilterTask: 'Participles are highlighted, all four kinds in one color. Choose one under Filter to see just that kind.', legend: [['ʁ-participle', 'читающий', 'participle']] },
        click: { task: 'Click every {f}participle.', tip: 'Look for -ущ-/-ющ-/-ащ-/-ящ- (читающий), -вш-/-ш- (читавший), -ем-/-им- (читаемый) and -нн-/-т- (прочитанный).' },
        mc: { task: 'Pick the right kind of participle.', tip: 'Active: the noun does the action (читающий мальчик). Passive: it’s done to the noun (прочитанная книга).' },
        cloze: { task: 'Type the participle; the gray hint is the verb’s infinitive.', tip: 'Match the case, gender and number of the noun it describes.' },
    },
    phonetics: {
        color: { task: 'Words are shown as they’re pronounced.', tip: 'Compare them with the spelling: unstressed о sounds like [а], and unstressed е and я like [и].' },
        click: { task: 'Hover over a word to see how it’s pronounced.', tip: 'Unstressed о sounds like [а], and unstressed е and я like [и].', how: null },
        mc: { task: 'Pick the correct pronunciation of each word.', tip: 'The wrong options put the stress on another vowel, which changes how the vowels sound.' },
    },
    prepositions: {
        color: { task: 'Prepositions are highlighted.', legend: [['ʁ-preposition', 'в', 'preposition']] },
        click: { task: 'Click every preposition.', tip: 'Prepositions are short words before a noun or pronoun: в, на, с, к, о, у, за, по…' },
        mc: { task: 'Pick the preposition that fits.', tip: 'The case of the next word narrows it down.' },
        cloze: { task: 'Type the missing preposition.', tip: 'There’s no hint: the case of the next word is your clue.' },
    },
    roots: {
        color: { task: 'Each word’s root is highlighted. Hover over a root to see its meaning.', tip: 'The table below lists the roots in the text.' },
        mc: { task: 'Each word’s root is hidden. Hover over the menu to see it, then pick what the root means.' },
    },
    'verb-aspect-pairs': {
        color: { task: 'Verbs are colored by aspect.', tip: 'Perfective: one completed action or result. Imperfective: ongoing, repeated, or just naming the action.', legend: [['ʁ-perfective', 'прочитал', 'perfective'], ['ʁ-imperfective', 'читал', 'imperfective']] },
        click: { task: 'Click every {f}verb.', noFilterTask: 'Choose an aspect under Filter, then click every verb with that aspect.', tip: 'Perfective verbs often have a prefix (прочитать) or -ну- (крикнуть); imperfective ones often have -ыва-/-ива- (переписывать).' },
        mc: { task: 'Pick the verb in the aspect that fits.', tip: 'Ongoing or repeated action: imperfective. One completed action or result: perfective.' },
        cloze: { task: 'Type the verb in the right aspect and form; the gray hint shows the pair (imperfective/perfective).', tip: 'Ongoing or repeated action: imperfective. One completed action or result: perfective.' },
    },
    'verb-tense': {
        filterWords: { Pst: 'past-tense ', Prs: 'present-tense ', Fut: 'future-tense ' },
        color: { task: '{f}verbs are highlighted.', noFilterTask: 'Verbs are highlighted, all tenses in one color. Choose a tense under Filter to see just that one.', legend: [['ʁ-tense', 'читал', 'verb']] },
        click: { task: 'Click every {f}verb.', noFilterTask: 'Choose a tense under Filter, then click every verb in that tense.', tip: 'Past tense ends in -л, -ла, -ло, -ли. A perfective verb with present-tense endings is future (прочитаю).' },
        mc: { task: 'Pick the tense that fits.', tip: 'Look for time words (вчера, сейчас, завтра). The imperfective future is two words: буду читать.' },
        cloze: { task: 'Type the verb in the right tense; the gray hint is its infinitive.', tip: 'Look for time words (вчера, сейчас, завтра).' },
    },
    verbs: {
        color: { task: '{f}verbs are highlighted.', legend: [['ʁ-verb', 'читает', 'verb']] },
        click: { task: 'Click every {f}verb.', tip: 'Infinitives (читать) and commands (читай) count too.' },
        mc: { task: 'Pick the form that matches the subject.', tip: 'Present and future: person and number (я читаю, мы читаем). Past: gender and number (он читал, она читала).' },
        cloze: { task: 'Type the verb in the form that matches its subject; the gray hint is its infinitive.', tip: 'Present and future: person and number. Past: gender and number.' },
    },
    'word-stress': {
        color: { task: 'Stress marks are added to each word of more than one syllable.', legend: RLTK_STRESS_CURSORS },
        click: { task: 'Click the vowel that carries the stress.', tip: 'One-syllable words are skipped. A few longer words, such as обо, are unstressed, so they have nothing to click.', how: 'Right: it turns green and the stress is shown. Wrong: it flashes red; try again.', legend: RLTK_STRESS_CURSORS },
        mc: { task: 'Pick where the stress falls in each word.', tip: 'One-syllable words, and words whose stress is unknown or ambiguous, are left as they are.' },
        hover: { task: 'Hover over a word of more than one syllable to see its stress.', legend: RLTK_STRESS_CURSORS },
    },
};

Object.assign(RussianToolsSidePanel.prototype, {
    updateActivityGuide() {
        const box = document.getElementById('activity-guide');
        if (!box) return;
        const topic = document.getElementById('topic-menu').value;
        const filterMenu = document.getElementById('filter-menu');
        const activity = document.getElementById('activity-menu').value;
        const topicGuide = RLTK_ACTIVITY_GUIDE[topic];
        const entry = topicGuide && topicGuide[activity];
        box.hidden = !entry;
        if (!entry) return;

        const filter = filterMenu.value;
        const filtered = filter !== 'all' && filter !== 'unselected';
        const filterText = filtered ? filterMenu.selectedOptions[0].textContent : '';
        const words = filtered ? (topicGuide.filterWords?.[filter] ?? `${filterText.toLowerCase()} `) : '';
        const task = (!filtered && entry.noFilterTask) || entry.task.replace('{f}', words);
        const shared = entry.how === undefined ? RLTK_ACTIVITY_HOW[activity] : null;

        box.querySelector('.activity-guide-task').textContent = task.charAt(0).toUpperCase() + task.slice(1);
        const tip = box.querySelector('.activity-guide-tip');
        tip.hidden = !entry.tip;
        tip.lastChild.textContent = entry.tip ? ` ${entry.tip}` : '';
        const how = box.querySelector('.activity-guide-how');
        how.textContent = entry.how || shared?.how || '';
        how.hidden = !how.textContent;

        const legend = box.querySelector('.activity-guide-legend');
        legend.replaceChildren(...(entry.legend || shared?.legend || []).map(item => {
            const li = document.createElement('li');
            const sample = document.createElement('span');
            if (item.length === 3) {
                sample.className = `activity-guide-swatch ${item[0]}`;
                sample.textContent = item[1];
            } else {
                sample.className = 'activity-guide-icon';
                sample.textContent = item[0];
            }
            li.append(sample, ` ${item[item.length - 1]}`);
            return li;
        }));
        legend.hidden = !legend.children.length;
    },
});
