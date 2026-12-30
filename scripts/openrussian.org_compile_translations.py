import csv
import json
import os
import re

# Paths
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORDS_FILE = os.path.join(BASE_DIR, 'docs', 'rltk', 'resources', 'models', 'openrussian.org-words.csv')
TRANSLATIONS_FILE = os.path.join(BASE_DIR, 'docs', 'rltk', 'resources', 'models', 'openrussian.org-translations.csv')
OUTPUT_FILE = os.path.join(BASE_DIR, 'docs', 'rltk', 'resources', 'models', 'openrussian-translations-eng.json')

def normalize_lemma(lemma):
    if not lemma:
        return ""
    # Remove stress marks (combining acute accent)
    lemma = lemma.replace('\u0301', '')
    # Remove digits (superscript numbers often used for homonyms)
    lemma = re.sub(r'\d+', '', lemma)
    # Case folding
    lemma = lemma.lower()
    return lemma.strip()

def load_words(filepath):
    words = {}
    if not os.path.exists(filepath):
        print(f"File not found: {filepath}")
        return words

    with open(filepath, 'r', encoding='utf-8-sig') as f:
        reader = csv.DictReader(f, delimiter='\t')
        for row in reader:
            word_id = row['id']
            words[word_id] = {
                'lemma': row['bare'],
                'type': row['type'],
                'audio': row['audio']
            }
    return words

GEORGIAN = re.compile(r'[\u10A0-\u10FF]+')

def english_only(text):
    """A few English rows also hold Georgian words; drop them."""
    if not GEORGIAN.search(text):
        return text
    items = [item.strip() for item in GEORGIAN.sub('', text).split(',')]
    return ', '.join(item for item in items if item)

def load_translations(filepath):
    translations = {}
    if not os.path.exists(filepath):
        print(f"File not found: {filepath}")
        return translations

    with open(filepath, 'r', encoding='utf-8-sig') as f:
        reader = csv.DictReader(f, delimiter='\t')
        for row in reader:
            if row['lang'] == 'en':
                tl = english_only(row['tl'])
                if tl:
                    translations.setdefault(row['word_id'], []).append(tl)
    return translations

# Audio files are all in OpenRussian's Yandex cache on S3, named by MD5; the
# side panel rebuilds the URL from the hash (AUDIO_URL in sidepanel/vocabulary.js).
AUDIO_URL = re.compile(r'^https://s3\.eu-central-1\.amazonaws\.com/openrussian/audio/yandex-cache/md5_([0-9a-f]{32})\.mp3$')

def compact_entry(audio_url, translations_list):
    """[audio MD5 or "", gloss] for one word."""
    audio = ''
    if audio_url:
        match = AUDIO_URL.match(audio_url)
        if not match:
            raise ValueError(f'Unexpected audio URL: {audio_url}')
        audio = match.group(1)
    return [audio, ", ".join(translations_list)]

def main():
    print(f"Reading words from {WORDS_FILE}...")
    words = load_words(WORDS_FILE)

    print(f"Reading translations from {TRANSLATIONS_FILE}...")
    translations = load_translations(TRANSLATIONS_FILE)

    print("Compiling data...")
    lemma_entries = {}

    # Group by lemma
    lemma_groups = {}
    for word_id, word_data in words.items():
        raw_lemma = word_data['lemma']
        if not raw_lemma:
            continue

        lemma = normalize_lemma(raw_lemma)

        if lemma not in lemma_groups:
            lemma_groups[lemma] = []
        lemma_groups[lemma].append(word_id)

    for lemma, word_ids in lemma_groups.items():
        # Collect all entries for this lemma
        entries = []
        for word_id in word_ids:
            word_data = words[word_id]
            word_trans = translations.get(word_id, [])

            # Only include if we have translations
            if not word_trans:
                continue

            # Filter out broken audio links from openrussian.org
            audio_url = word_data['audio']
            if audio_url and 'openrussian.org' in audio_url:
                audio_url = ''

            entries.append({
                'type': word_data['type'],
                'audio': audio_url,
                'translations': word_trans
            })

        if not entries:
            continue

        pos_map = {}
        seen_entries = set()

        for entry in entries:
            # Create a unique key for the entry to avoid exact duplicates
            # Sort translations to ensure order doesn't matter for duplication check
            entry_key = (entry['type'], entry['audio'], tuple(sorted(entry['translations'])))
            if entry_key in seen_entries:
                continue
            seen_entries.add(entry_key)

            pos_map.setdefault(entry['type'], []).append(compact_entry(entry['audio'], entry['translations']))

        if pos_map:
            lemma_entries[lemma] = pos_map

    print(f"Writing {len(lemma_entries)} entries to {OUTPUT_FILE}...")
    with open(OUTPUT_FILE, 'w', encoding='utf-8') as f:
        # One lemma per line: compact, but still readable in a diff.
        f.write('{\n')
        lines = [f'{json.dumps(lemma, ensure_ascii=False)}:{json.dumps(lemma_entries[lemma], ensure_ascii=False, separators=(",", ":"))}'
                 for lemma in sorted(lemma_entries)]
        f.write(',\n'.join(lines))
        f.write('\n}\n')

if __name__ == "__main__":
    main()
