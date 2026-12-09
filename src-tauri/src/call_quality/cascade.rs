//! Two-model ASR cascade: keep the base transcript as the authority and borrow
//! only Latin terms from the donor transcript when they sound close enough.
//!
//! The implementation follows the cascade from the Habr article and the agent
//! prompt: word-level difflib-style alignment, replacement candidates only from
//! `replace` opcodes, a Latin-only donor rule, a Russian service-word guard,
//! digit preservation, and greedy 1–4 word span matching. Similarity is the
//! Levenshtein ratio of phonetic keys (1 - distance / max length).
//!
//! This module is deliberately self-contained: it uses `std` only and does not
//! depend on the rest of the crate, so it can be wired into the module tree
//! separately.

/// Default minimum phonetic similarity for accepting a donor replacement.
pub const DEFAULT_SIMILARITY_THRESHOLD: f32 = 0.4;

/// The largest number of words on either side of a candidate span.
const MAX_SPAN_WORDS: usize = 4;

/// Cap for the LCS matrix. Larger inputs are aligned in deterministic chunks so
/// a pathological transcript cannot exhaust memory.
const MAX_LCS_CELLS: usize = 4_000_000;

/// Word count of one fallback alignment chunk.
const ALIGNMENT_CHUNK_WORDS: usize = 256;

/// Safety budget for candidate checks inside one `replace` opcode. Real
/// divergence regions are short; the cap only protects against pathological
/// inputs where both transcripts share almost no words.
const MAX_SPAN_CANDIDATES: usize = 100_000;

/// Tolerance for comparing against an `f32` threshold converted to `f64`
/// (for example `0.6f32 as f64` is slightly above `0.6`).
const SIMILARITY_EPSILON: f64 = 1e-6;

/// Multi-word donor spans must also match the beginning and the end of the
/// base span. This keeps a term such as `App Kit` working while refusing a
/// whole English phrase like `I use AppKit` that merely contains the term.
const EDGE_SIMILARITY_THRESHOLD: f64 = 0.5;

/// English articles are almost never terms a transcript should borrow. Keeping
/// them out of donor spans prevents phrases like "the tests" from replacing a
/// phonetically similar Russian word. Only articles are listed: other English
/// function words can be legitimate IT keywords (`for`, `if`, `in`, `on`, ...)
/// or acronyms (`IT`, `OR`, `AND`, `US`), so they are left to the similarity
/// threshold.
const ENGLISH_ARTICLES: &[&str] = &["a", "an", "the"];

/// One accepted base → donor replacement.
#[derive(Debug, Clone, PartialEq)]
pub struct CascadeReplacement {
    /// The original base span (including attached punctuation).
    pub base: String,
    /// The donor span as it appeared in the donor transcript.
    pub donor: String,
    /// Phonetic similarity of the two spans, in `0.0..=1.0`.
    pub similarity: f32,
}

/// Result of running the cascade over one chunk of text.
#[derive(Debug, Clone, PartialEq)]
pub struct CascadeResult {
    pub text: String,
    pub replacements: Vec<CascadeReplacement>,
}

/// Runs the cascade with [`DEFAULT_SIMILARITY_THRESHOLD`].
pub fn cascade_text(base: &str, donor: &str) -> CascadeResult {
    cascade_text_with_threshold(base, donor, DEFAULT_SIMILARITY_THRESHOLD)
}

/// Runs the cascade, replacing a base span only when its phonetic similarity to
/// a Latin donor span is at least `threshold`.
///
/// The base text is authoritative: untouched words and their whitespace are
/// copied byte-for-byte from `base`. Empty inputs and inputs without a usable
/// replacement are returned unchanged.
pub fn cascade_text_with_threshold(base: &str, donor: &str, threshold: f32) -> CascadeResult {
    let base_tokens = tokenize(base);
    let donor_tokens = tokenize(donor);
    if base_tokens.is_empty() || donor_tokens.is_empty() {
        return CascadeResult {
            text: base.to_owned(),
            replacements: Vec::new(),
        };
    }

    let (actions, replacements) =
        collect_actions(&base_tokens, &donor_tokens, f64::from(threshold));
    if actions.is_empty() {
        return CascadeResult {
            text: base.to_owned(),
            replacements,
        };
    }

    CascadeResult {
        text: apply_actions(base, &base_tokens, &actions),
        replacements,
    }
}

/// Builds a compact phonetic key for a word.
///
/// Latin is transliterated with English reading rules, Cyrillic is kept (with
/// `ё`/`э` → `е`, `й`/`ы` → `и`, and `ь`/`ъ` dropped), everything except
/// letters and digits is discarded, and repeated letters are collapsed.
pub fn phonetic_key(word: &str) -> String {
    let chars: Vec<char> = word.chars().flat_map(char::to_lowercase).collect();
    let mut key = String::with_capacity(chars.len());
    let mut index = 0;

    while index < chars.len() {
        let current = chars[index];
        if current.is_ascii_alphabetic() {
            let next = chars.get(index + 1).copied();
            let digraph = match (current, next) {
                ('c', Some('h')) => Some(("ч", 2)),
                ('s', Some('h')) => Some(("ш", 2)),
                ('t', Some('h')) => Some(("т", 2)),
                ('p', Some('h')) => Some(("ф", 2)),
                ('c', Some('k')) => Some(("к", 2)),
                ('q', Some('u')) => Some(("кв", 2)),
                ('n', Some('g')) => Some(("нг", 2)),
                ('o', Some('o')) => Some(("у", 2)),
                ('e', Some('e')) => Some(("и", 2)),
                ('e', Some('a')) => Some(("и", 2)),
                ('i', Some('e')) => Some(("и", 2)),
                ('o', Some('u')) => Some(("у", 2)),
                ('a', Some('u')) => Some(("о", 2)),
                ('a', Some('w')) => Some(("о", 2)),
                ('a', Some('i')) => Some(("ей", 2)),
                ('a', Some('y')) => Some(("ей", 2)),
                ('o', Some('y')) => Some(("ой", 2)),
                ('o', Some('i')) => Some(("ой", 2)),
                ('e', Some('y')) => Some(("ей", 2)),
                ('e', Some('i')) => Some(("ей", 2)),
                _ => None,
            };
            if let Some((mapped, consumed)) = digraph {
                for ch in mapped.chars() {
                    push_collapsed(&mut key, ch);
                }
                index += consumed;
                continue;
            }

            let mapped = match current {
                'a' => "а",
                'b' => "б",
                'c' => {
                    if matches!(next, Some('e' | 'i' | 'y')) {
                        "с"
                    } else {
                        "к"
                    }
                }
                'd' => "д",
                'e' => "е",
                'f' => "ф",
                'g' => "г",
                'h' => "х",
                'i' => "и",
                'j' => "дж",
                'k' => "к",
                'l' => "л",
                'm' => "м",
                'n' => "н",
                'o' => "о",
                'p' => "п",
                'q' => "к",
                'r' => "р",
                's' => "с",
                't' => "т",
                'u' => "у",
                'v' => "в",
                'w' => "в",
                'x' => "кс",
                'y' => {
                    if is_latin_word_end(&chars, index + 1) {
                        "й"
                    } else {
                        "и"
                    }
                }
                'z' => "з",
                _ => "",
            };
            for ch in mapped.chars() {
                push_collapsed(&mut key, ch);
            }
            index += 1;
        } else if is_cyrillic(current) {
            match current {
                'ё' | 'э' => push_collapsed(&mut key, 'е'),
                'й' | 'ы' => push_collapsed(&mut key, 'и'),
                'ь' | 'ъ' => {}
                _ => push_collapsed(&mut key, current),
            }
            index += 1;
        } else if current.is_alphanumeric() {
            push_collapsed(&mut key, current);
            index += 1;
        } else {
            index += 1;
        }
    }

    key
}

/// Phonetic similarity of two arbitrary strings:
/// `1 - Levenshtein(phonetic_key(left), phonetic_key(right)) / max(len)`.
///
/// Two empty keys are considered identical (`1.0`); one empty key is `0.0`.
#[allow(dead_code)] // Public diagnostic helper; the pipeline uses `cascade_text`.
pub fn sound_similarity(left: &str, right: &str) -> f32 {
    key_similarity(&phonetic_key(left), &phonetic_key(right)) as f32
}

#[derive(Debug)]
struct Token<'a> {
    text: &'a str,
    bare: String,
    key: String,
    start: usize,
    end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tag {
    Equal,
    Replace,
    Delete,
    Insert,
}

#[derive(Debug, Clone, Copy)]
struct Opcode {
    tag: Tag,
    i1: usize,
    i2: usize,
    j1: usize,
    j2: usize,
}

#[derive(Debug)]
struct ReplacementAction {
    base_start: usize,
    base_end: usize,
    text: String,
}

#[derive(Debug, Clone, Copy)]
struct Candidate {
    base_start: usize,
    base_end: usize,
    donor_end: usize,
    similarity: f64,
}

fn tokenize(text: &str) -> Vec<Token<'_>> {
    let mut tokens = Vec::new();
    let mut start = None;
    for (index, ch) in text.char_indices() {
        if ch.is_whitespace() {
            if let Some(start) = start.take() {
                tokens.push(make_token(text, start, index));
            }
        } else if start.is_none() {
            start = Some(index);
        }
    }
    if let Some(start) = start {
        tokens.push(make_token(text, start, text.len()));
    }
    tokens
}

fn make_token(text: &str, start: usize, end: usize) -> Token<'_> {
    let raw = &text[start..end];
    Token {
        text: raw,
        bare: bare_word(raw),
        key: phonetic_key(raw),
        start,
        end,
    }
}

/// Alignment form of a word: lowercased, punctuation removed, hyphens kept.
fn bare_word(word: &str) -> String {
    word.chars()
        .flat_map(char::to_lowercase)
        .filter(|ch| ch.is_alphanumeric() || *ch == '-' || *ch == '_')
        .collect()
}

fn is_cyrillic(ch: char) -> bool {
    matches!(ch, '\u{0400}'..='\u{052F}')
}

fn is_latin_word_end(chars: &[char], next_index: usize) -> bool {
    match chars.get(next_index) {
        Some(ch) => !ch.is_ascii_alphabetic(),
        None => true,
    }
}

fn push_collapsed(key: &mut String, ch: char) {
    if ch.is_alphabetic() && key.ends_with(ch) {
        return;
    }
    key.push(ch);
}

fn span_key(tokens: &[Token<'_>]) -> String {
    let capacity = tokens.iter().map(|token| token.key.len()).sum();
    let mut key = String::with_capacity(capacity);
    for token in tokens {
        key.push_str(&token.key);
    }
    key
}

#[allow(dead_code)] // Used by `sound_similarity` and its diagnostics.
fn key_similarity(left: &str, right: &str) -> f64 {
    let left_len = left.chars().count();
    let right_len = right.chars().count();
    let max_len = left_len.max(right_len);
    if max_len == 0 {
        return 1.0;
    }
    1.0 - levenshtein(left, right) as f64 / max_len as f64
}

/// Returns the similarity when it can reach `threshold`, otherwise `none`.
/// The length-gap check is a safe prefilter: it cannot reject a real match.
fn similarity_at_least(left: &str, right: &str, threshold: f64) -> Option<f64> {
    let left_len = left.chars().count();
    let right_len = right.chars().count();
    let max_len = left_len.max(right_len);
    if max_len == 0 {
        return (1.0 + SIMILARITY_EPSILON >= threshold).then_some(1.0);
    }
    let minimum_possible = 1.0 - left_len.abs_diff(right_len) as f64 / max_len as f64;
    if minimum_possible + SIMILARITY_EPSILON < threshold {
        return None;
    }
    let similarity = 1.0 - levenshtein(left, right) as f64 / max_len as f64;
    (similarity + SIMILARITY_EPSILON >= threshold).then_some(similarity)
}

/// Checks that a multi-word donor span covers the whole base span instead of
/// borrowing a phrase that happens to contain one matched term at its end.
fn donor_span_edges_match(base_key: &str, donor_span: &[Token<'_>]) -> bool {
    if donor_span.len() <= 1 {
        return true;
    }
    let base_chars: Vec<char> = base_key.chars().collect();
    if base_chars.is_empty() {
        return false;
    }

    let first_key = &donor_span[0].key;
    let last_key = &donor_span[donor_span.len() - 1].key;
    let first_len = first_key.chars().count().min(base_chars.len());
    let last_len = last_key.chars().count().min(base_chars.len());
    let base_prefix: String = base_chars[..first_len].iter().collect();
    let base_suffix: String = base_chars[base_chars.len() - last_len..].iter().collect();

    similarity_at_least(first_key, &base_prefix, EDGE_SIMILARITY_THRESHOLD).is_some()
        && similarity_at_least(last_key, &base_suffix, EDGE_SIMILARITY_THRESHOLD).is_some()
}

fn levenshtein(left: &str, right: &str) -> usize {
    if left == right {
        return 0;
    }
    let left: Vec<char> = left.chars().collect();
    let right: Vec<char> = right.chars().collect();
    if left.is_empty() {
        return right.len();
    }
    if right.is_empty() {
        return left.len();
    }

    let mut previous: Vec<usize> = (0..=right.len()).collect();
    let mut current = vec![0usize; right.len() + 1];
    for (left_index, &left_char) in left.iter().enumerate() {
        current[0] = left_index + 1;
        for (right_index, &right_char) in right.iter().enumerate() {
            let substitution = previous[right_index] + if left_char == right_char { 0 } else { 1 };
            current[right_index + 1] = (previous[right_index + 1] + 1)
                .min(current[right_index] + 1)
                .min(substitution);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[right.len()]
}

fn diff_words(base: &[Token<'_>], donor: &[Token<'_>]) -> Vec<Opcode> {
    let base_len = base.len();
    let donor_len = donor.len();
    let prefix = base
        .iter()
        .zip(donor)
        .take_while(|(base_token, donor_token)| base_token.bare == donor_token.bare)
        .count();
    let suffix = base[prefix..]
        .iter()
        .rev()
        .zip(donor[prefix..].iter().rev())
        .take_while(|(base_token, donor_token)| base_token.bare == donor_token.bare)
        .count();

    let mut opcodes = Vec::new();
    if prefix > 0 {
        opcodes.push(Opcode {
            tag: Tag::Equal,
            i1: 0,
            i2: prefix,
            j1: 0,
            j2: prefix,
        });
    }

    let base_middle = &base[prefix..base_len - suffix];
    let donor_middle = &donor[prefix..donor_len - suffix];
    if !base_middle.is_empty() || !donor_middle.is_empty() {
        if base_middle.len().saturating_mul(donor_middle.len()) <= MAX_LCS_CELLS {
            push_offset(
                &mut opcodes,
                lcs_opcodes(base_middle, donor_middle),
                prefix,
                prefix,
            );
        } else {
            let chunk_count = base_middle
                .len()
                .div_ceil(ALIGNMENT_CHUNK_WORDS)
                .max(donor_middle.len().div_ceil(ALIGNMENT_CHUNK_WORDS));
            for chunk in 0..chunk_count {
                let base_chunk_start = chunk * ALIGNMENT_CHUNK_WORDS;
                let donor_chunk_start = chunk * ALIGNMENT_CHUNK_WORDS;
                let base_chunk_end =
                    (base_chunk_start + ALIGNMENT_CHUNK_WORDS).min(base_middle.len());
                let donor_chunk_end =
                    (donor_chunk_start + ALIGNMENT_CHUNK_WORDS).min(donor_middle.len());
                let base_chunk = if base_chunk_start < base_middle.len() {
                    &base_middle[base_chunk_start..base_chunk_end]
                } else {
                    &[]
                };
                let donor_chunk = if donor_chunk_start < donor_middle.len() {
                    &donor_middle[donor_chunk_start..donor_chunk_end]
                } else {
                    &[]
                };
                if base_chunk.is_empty() && donor_chunk.is_empty() {
                    continue;
                }
                push_offset(
                    &mut opcodes,
                    lcs_opcodes(base_chunk, donor_chunk),
                    prefix + base_chunk_start.min(base_middle.len()),
                    prefix + donor_chunk_start.min(donor_middle.len()),
                );
            }
        }
    }

    if suffix > 0 {
        opcodes.push(Opcode {
            tag: Tag::Equal,
            i1: base_len - suffix,
            i2: base_len,
            j1: donor_len - suffix,
            j2: donor_len,
        });
    }

    opcodes
}

fn lcs_opcodes(base: &[Token<'_>], donor: &[Token<'_>]) -> Vec<Opcode> {
    let base_len = base.len();
    let donor_len = donor.len();
    if base_len == 0 && donor_len == 0 {
        return Vec::new();
    }
    if base_len == 0 {
        return vec![Opcode {
            tag: Tag::Insert,
            i1: 0,
            i2: 0,
            j1: 0,
            j2: donor_len,
        }];
    }
    if donor_len == 0 {
        return vec![Opcode {
            tag: Tag::Delete,
            i1: 0,
            i2: base_len,
            j1: 0,
            j2: 0,
        }];
    }

    let width = donor_len + 1;
    let mut matrix = vec![0u32; (base_len + 1) * width];
    for (base_index, base_token) in base.iter().enumerate() {
        let row = base_index + 1;
        for (donor_index, donor_token) in donor.iter().enumerate() {
            let column = donor_index + 1;
            let value = if base_token.bare == donor_token.bare {
                matrix[(row - 1) * width + column - 1] + 1
            } else {
                matrix[(row - 1) * width + column].max(matrix[row * width + column - 1])
            };
            matrix[row * width + column] = value;
        }
    }

    let mut pairs = Vec::with_capacity(matrix[base_len * width + donor_len] as usize);
    let mut base_index = base_len;
    let mut donor_index = donor_len;
    while base_index > 0 && donor_index > 0 {
        if base[base_index - 1].bare == donor[donor_index - 1].bare {
            pairs.push((base_index - 1, donor_index - 1));
            base_index -= 1;
            donor_index -= 1;
        } else if matrix[(base_index - 1) * width + donor_index]
            >= matrix[base_index * width + donor_index - 1]
        {
            base_index -= 1;
        } else {
            donor_index -= 1;
        }
    }
    pairs.reverse();

    let mut opcodes = Vec::new();
    let mut base_cursor = 0;
    let mut donor_cursor = 0;
    for (base_match, donor_match) in pairs {
        push_gap(
            &mut opcodes,
            base_cursor,
            base_match,
            donor_cursor,
            donor_match,
        );
        opcodes.push(Opcode {
            tag: Tag::Equal,
            i1: base_match,
            i2: base_match + 1,
            j1: donor_match,
            j2: donor_match + 1,
        });
        base_cursor = base_match + 1;
        donor_cursor = donor_match + 1;
    }
    push_gap(&mut opcodes, base_cursor, base_len, donor_cursor, donor_len);
    opcodes
}

fn push_gap(
    opcodes: &mut Vec<Opcode>,
    base_start: usize,
    base_end: usize,
    donor_start: usize,
    donor_end: usize,
) {
    let tag = match (base_start < base_end, donor_start < donor_end) {
        (true, true) => Tag::Replace,
        (true, false) => Tag::Delete,
        (false, true) => Tag::Insert,
        (false, false) => return,
    };
    opcodes.push(Opcode {
        tag,
        i1: base_start,
        i2: base_end,
        j1: donor_start,
        j2: donor_end,
    });
}

fn push_offset(
    opcodes: &mut Vec<Opcode>,
    local: Vec<Opcode>,
    base_offset: usize,
    donor_offset: usize,
) {
    for mut opcode in local {
        opcode.i1 += base_offset;
        opcode.i2 += base_offset;
        opcode.j1 += donor_offset;
        opcode.j2 += donor_offset;
        push_merged(opcodes, opcode);
    }
}

fn push_merged(opcodes: &mut Vec<Opcode>, opcode: Opcode) {
    if let Some(previous) = opcodes.last_mut() {
        if previous.tag == Tag::Equal
            && opcode.tag == Tag::Equal
            && previous.i2 == opcode.i1
            && previous.j2 == opcode.j1
        {
            previous.i2 = opcode.i2;
            previous.j2 = opcode.j2;
            return;
        }
    }
    opcodes.push(opcode);
}

fn collect_actions(
    base: &[Token<'_>],
    donor: &[Token<'_>],
    threshold: f64,
) -> (Vec<ReplacementAction>, Vec<CascadeReplacement>) {
    let opcodes = diff_words(base, donor);
    let mut actions = Vec::new();
    let mut replacements = Vec::new();

    for opcode in opcodes {
        if opcode.tag != Tag::Replace {
            continue;
        }

        let mut base_cursor = opcode.i1;
        let mut donor_cursor = opcode.j1;
        let mut candidates_checked = 0usize;

        'replace_opcode: while donor_cursor < opcode.j2 {
            let mut max_donor_span = 0usize;
            while max_donor_span < MAX_SPAN_WORDS && donor_cursor + max_donor_span < opcode.j2 {
                let token = &donor[donor_cursor + max_donor_span];
                let allowed = if max_donor_span == 0 {
                    donor_word_can_start_span(token)
                } else {
                    donor_word_can_extend_span(token)
                };
                if !allowed {
                    break;
                }
                max_donor_span += 1;
            }
            if max_donor_span == 0 {
                donor_cursor += 1;
                continue;
            }

            let mut best: Option<Candidate> = None;
            for donor_len in 1..=max_donor_span {
                let donor_span = &donor[donor_cursor..donor_cursor + donor_len];
                let donor_key = span_key(donor_span);

                for base_start in base_cursor..opcode.i2 {
                    let max_base_len = MAX_SPAN_WORDS.min(opcode.i2 - base_start);
                    for base_len in 1..=max_base_len {
                        candidates_checked += 1;
                        if candidates_checked > MAX_SPAN_CANDIDATES {
                            break 'replace_opcode;
                        }

                        let base_end = base_start + base_len;
                        let base_span = &base[base_start..base_end];
                        if base_span.iter().any(|token| token.key.is_empty())
                            || contains_service_word(base_span)
                            || loses_digits(base_span, donor_span)
                        {
                            continue;
                        }

                        let base_key = span_key(base_span);
                        if donor_span.len() > 1 && !donor_span_edges_match(&base_key, donor_span) {
                            continue;
                        }
                        let Some(similarity) =
                            similarity_at_least(&base_key, &donor_key, threshold)
                        else {
                            continue;
                        };

                        let is_better = match best {
                            Some(current) => similarity > current.similarity,
                            None => true,
                        };
                        if is_better {
                            best = Some(Candidate {
                                base_start,
                                base_end,
                                donor_end: donor_cursor + donor_len,
                                similarity,
                            });
                        }
                    }
                }
            }

            let Some(candidate) = best else {
                donor_cursor += 1;
                continue;
            };

            let base_span = &base[candidate.base_start..candidate.base_end];
            let donor_span = &donor[donor_cursor..candidate.donor_end];
            let replacement_text = build_replacement_text(base_span, donor_span);
            replacements.push(CascadeReplacement {
                base: join_token_text(base_span),
                donor: join_token_text(donor_span),
                similarity: candidate.similarity as f32,
            });
            actions.push(ReplacementAction {
                base_start: candidate.base_start,
                base_end: candidate.base_end,
                text: replacement_text,
            });
            base_cursor = candidate.base_end;
            donor_cursor = candidate.donor_end;
        }
    }

    (actions, replacements)
}

fn apply_actions(base: &str, base_tokens: &[Token<'_>], actions: &[ReplacementAction]) -> String {
    let mut output = String::with_capacity(base.len());
    let mut copied_until = 0;
    for action in actions {
        let start = base_tokens[action.base_start].start;
        let end = base_tokens[action.base_end - 1].end;
        if start < copied_until {
            continue;
        }
        output.push_str(&base[copied_until..start]);
        output.push_str(&action.text);
        copied_until = end;
    }
    output.push_str(&base[copied_until..]);
    output
}

fn donor_word_can_start_span(token: &Token<'_>) -> bool {
    is_donor_token(token.text)
        && has_latin_letter(token.text)
        && !is_english_article(&token.bare, token.text)
}

fn donor_word_can_extend_span(token: &Token<'_>) -> bool {
    is_donor_token(token.text) && !is_english_article(&token.bare, token.text)
}

/// A donor token may be a Latin word, a number, or punctuation, but it must
/// contain at least one letter or digit and no Cyrillic.
fn is_donor_token(word: &str) -> bool {
    let mut has_alphanumeric = false;
    for ch in word.chars() {
        if is_latin_letter(ch) || ch.is_ascii_digit() {
            has_alphanumeric = true;
        } else if !is_donor_punctuation(ch) {
            return false;
        }
    }
    has_alphanumeric
}

fn has_latin_letter(word: &str) -> bool {
    word.chars().any(is_latin_letter)
}

fn is_latin_letter(ch: char) -> bool {
    ch.is_ascii_alphabetic()
        || (ch.is_alphabetic() && matches!(ch, '\u{00C0}'..='\u{024F}' | '\u{1E00}'..='\u{1EFF}'))
}

fn is_donor_punctuation(ch: char) -> bool {
    ch.is_ascii_punctuation()
        || matches!(
            ch,
            '«' | '»' | '“' | '”' | '„' | '‘' | '’' | '…' | '–' | '—'
        )
}

fn contains_service_word(tokens: &[Token<'_>]) -> bool {
    tokens
        .iter()
        .any(|token| RUSSIAN_SERVICE_WORDS.contains(&token.bare.as_str()))
}

fn is_english_article(word: &str, raw: &str) -> bool {
    ENGLISH_ARTICLES.contains(&word) && !is_all_caps_word(raw)
}

/// Case-sensitive check so acronyms such as `IT`, `US`, `OR` and `AND` keep
/// working while ordinary sentence-case function words are filtered out.
fn is_all_caps_word(word: &str) -> bool {
    let mut letters = 0usize;
    for ch in word.chars() {
        if ch.is_alphabetic() {
            letters += 1;
            if !ch.is_uppercase() {
                return false;
            }
        }
    }
    letters >= 2
}

/// Prepositions, conjunctions, particles, pronouns and other short function
/// words. A base span containing any of them is never replaced.
const RUSSIAN_SERVICE_WORDS: &[&str] = &[
    // Prepositions
    "в",
    "во",
    "без",
    "безо",
    "близ",
    "благодаря",
    "ввиду",
    "вдоль",
    "вместо",
    "вне",
    "внутри",
    "вокруг",
    "вопреки",
    "вроде",
    "вследствие",
    "возле",
    "для",
    "до",
    "за",
    "из",
    "из-за",
    "из-под",
    "изо",
    "к",
    "ко",
    "кроме",
    "между",
    "мимо",
    "на",
    "над",
    "надо",
    "навстречу",
    "напротив",
    "насчёт",
    "насчет",
    "о",
    "об",
    "обо",
    "около",
    "от",
    "ото",
    "перед",
    "передо",
    "по",
    "по-над",
    "под",
    "подо",
    "поперёк",
    "поперек",
    "после",
    "при",
    "про",
    "ради",
    "с",
    "сверх",
    "сквозь",
    "согласно",
    "со",
    "среди",
    "у",
    "через",
    // Conjunctions
    "а",
    "ан",
    "будто",
    "да",
    "если",
    "зато",
    "затем",
    "и",
    "или",
    "как",
    "когда",
    "либо",
    "но",
    "однако",
    "пока",
    "поскольку",
    "потому",
    "поэтому",
    "притом",
    "причем",
    "причём",
    "разве",
    "словно",
    "так",
    "также",
    "то",
    "тоже",
    "точно",
    "хотя",
    "что",
    "чтобы",
    "неужели",
    // Particles
    "-ка",
    "-либо",
    "-нибудь",
    "-то",
    "б",
    "бы",
    "ведь",
    "вон",
    "вот",
    "давай",
    "давайте",
    "даже",
    "же",
    "именно",
    "ли",
    "лишь",
    "не",
    "ни",
    "пускай",
    "пусть",
    "только",
    "уж",
    "уже",
    "хоть",
    "это",
    // Pronouns and other short function words. These also close known cascade
    // traps such as "нас" → NAS and "нет" → .NET.
    "вам",
    "вас",
    "ваш",
    "ваша",
    "ваше",
    "все",
    "весь",
    "всё",
    "вся",
    "вы",
    "где",
    "его",
    "ее",
    "её",
    "ему",
    "им",
    "их",
    "кем",
    "кто",
    "которое",
    "который",
    "которая",
    "которые",
    "куда",
    "меня",
    "мой",
    "моё",
    "мое",
    "моя",
    "мы",
    "нам",
    "нас",
    "наш",
    "наша",
    "наше",
    "неё",
    "нее",
    "него",
    "них",
    "нет",
    "она",
    "они",
    "оно",
    "он",
    "откуда",
    "свой",
    "своё",
    "свое",
    "своя",
    "та",
    "такая",
    "такие",
    "такое",
    "такой",
    "там",
    "те",
    "тебе",
    "тебя",
    "тот",
    "тут",
    "ты",
    "чем",
    "эта",
    "эти",
    "этот",
    "я",
    "здесь",
];

fn loses_digits(base: &[Token<'_>], donor: &[Token<'_>]) -> bool {
    let mut required = [0usize; 10];
    let mut has_digits = false;
    for token in base {
        for ch in token.text.chars() {
            if let Some(digit) = ch.to_digit(10) {
                required[digit as usize] += 1;
                has_digits = true;
            }
        }
    }
    if !has_digits {
        return false;
    }

    let mut available = [0usize; 10];
    for token in donor {
        for ch in token.text.chars() {
            if let Some(digit) = ch.to_digit(10) {
                available[digit as usize] += 1;
            }
        }
    }
    required
        .iter()
        .zip(available.iter())
        .any(|(required, available)| required > available)
}

fn build_replacement_text(base_span: &[Token<'_>], donor_span: &[Token<'_>]) -> String {
    let prefix = leading_punctuation(base_span[0].text);
    let suffix = trailing_punctuation(base_span[base_span.len() - 1].text);
    let donor_text = donor_span
        .iter()
        .map(|token| trim_trailing_sentence_punctuation(token.text))
        .collect::<Vec<_>>()
        .join(" ");

    let mut text = String::with_capacity(prefix.len() + donor_text.len() + suffix.len());
    if !prefix.is_empty() && !donor_text.starts_with(prefix) {
        text.push_str(prefix);
    }
    text.push_str(&donor_text);
    if !suffix.is_empty() && !donor_text.ends_with(suffix) {
        text.push_str(suffix);
    }
    text
}

fn leading_punctuation(word: &str) -> &str {
    let end = word
        .char_indices()
        .find(|(_, ch)| ch.is_alphanumeric())
        .map(|(index, _)| index)
        .unwrap_or(word.len());
    let prefix = &word[..end];
    if prefix.chars().all(is_opening_punctuation) {
        prefix
    } else {
        ""
    }
}

fn trailing_punctuation(word: &str) -> &str {
    let start = word
        .char_indices()
        .rev()
        .find(|(_, ch)| ch.is_alphanumeric())
        .map(|(index, ch)| index + ch.len_utf8())
        .unwrap_or(0);
    let suffix = &word[start..];
    if suffix.chars().all(is_closing_punctuation) {
        suffix
    } else {
        ""
    }
}

fn is_opening_punctuation(ch: char) -> bool {
    matches!(
        ch,
        '"' | '\'' | '«' | '„' | '“' | '‘' | '(' | '[' | '{' | '-' | '–' | '—'
    )
}

fn is_closing_punctuation(ch: char) -> bool {
    matches!(
        ch,
        '.' | ','
            | '!'
            | '?'
            | '…'
            | ';'
            | ':'
            | '"'
            | '\''
            | '»'
            | '”'
            | '’'
            | ')'
            | ']'
            | '}'
            | '-'
            | '–'
            | '—'
    )
}

fn trim_trailing_sentence_punctuation(word: &str) -> &str {
    word.trim_end_matches(['.', ',', '!', '?', '…', ';', ':'])
}

fn join_token_text(tokens: &[Token<'_>]) -> String {
    tokens
        .iter()
        .map(|token| token.text)
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f32, expected: f32) {
        assert!(
            (actual - expected).abs() < 1e-5,
            "expected {expected}, got {actual}"
        );
    }

    #[test]
    fn article_examples_are_replaced() {
        let appkit = cascade_text(
            "Мы используем апкид каждый день.",
            "Мы используем AppKit каждый день.",
        );
        assert_eq!(appkit.text, "Мы используем AppKit каждый день.");
        assert_eq!(appkit.replacements.len(), 1);
        assert_eq!(appkit.replacements[0].base, "апкид");
        assert_eq!(appkit.replacements[0].donor, "AppKit");
        assert_close(appkit.replacements[0].similarity, 0.8);

        let swift = cascade_text("Проект на Sweeft готов.", "Проект на Swift готов.");
        assert_eq!(swift.text, "Проект на Swift готов.");
        assert_eq!(swift.replacements.len(), 1);
        assert_eq!(swift.replacements[0].donor, "Swift");
        assert_close(swift.replacements[0].similarity, 1.0);

        let prometheus = cascade_text("Промиус собирает метрики.", "Prometheus собирает метрики.");
        assert_eq!(prometheus.text, "Prometheus собирает метрики.");
        assert_eq!(prometheus.replacements.len(), 1);
        assert_eq!(prometheus.replacements[0].base, "Промиус");
        assert_eq!(prometheus.replacements[0].donor, "Prometheus");
        assert!(prometheus.replacements[0].similarity >= 0.4);
    }

    #[test]
    fn plain_russian_words_are_never_replaced() {
        let same = cascade_text(
            "Мы обсуждали облако и сервер.",
            "Мы обсуждали облако и сервер.",
        );
        assert_eq!(same.text, "Мы обсуждали облако и сервер.");
        assert!(same.replacements.is_empty());

        let russian_donor = cascade_text("привет мир", "привет земля");
        assert_eq!(russian_donor.text, "привет мир");
        assert!(russian_donor.replacements.is_empty());
    }

    #[test]
    fn donor_russian_cannot_replace_base_russian() {
        let result = cascade_text("клот", "клод");
        assert_eq!(result.text, "клот");
        assert!(result.replacements.is_empty());

        let same = cascade_text("апкид", "апкид");
        assert_eq!(same.text, "апкид");
        assert!(same.replacements.is_empty());
    }

    #[test]
    fn digit_loss_is_rejected() {
        let lost = cascade_text("Сервер нпр1 упал.", "Сервер NPR упал.");
        assert_eq!(lost.text, "Сервер нпр1 упал.");
        assert!(lost.replacements.is_empty());

        let kept = cascade_text("Сервер нпр1 упал.", "Сервер NPR1 упал.");
        assert_eq!(kept.text, "Сервер NPR1 упал.");
        assert_eq!(kept.replacements.len(), 1);
        assert_eq!(kept.replacements[0].donor, "NPR1");
    }

    #[test]
    fn spaced_donor_digits_are_preserved() {
        let result = cascade_text("Сервер нпр1 упал.", "Сервер NPR 1 упал.");
        assert_eq!(result.text, "Сервер NPR 1 упал.");
        assert_eq!(result.replacements.len(), 1);
        assert_eq!(result.replacements[0].donor, "NPR 1");
    }

    #[test]
    fn service_words_block_replacement() {
        let pronoun = cascade_text("нас обманули", "NAS обманули");
        assert_eq!(pronoun.text, "нас обманули");
        assert!(pronoun.replacements.is_empty());

        let conjunction = cascade_text("и", "I");
        assert_eq!(conjunction.text, "и");
        assert!(conjunction.replacements.is_empty());

        let negative = cascade_text("нет", ".NET");
        assert_eq!(negative.text, "нет");
        assert!(negative.replacements.is_empty());
    }

    #[test]
    fn english_articles_are_not_borrowed() {
        let lower = cascade_text("тесты", "the");
        assert_eq!(lower.text, "тесты");
        assert!(lower.replacements.is_empty());

        let capitalized = cascade_text("тесты", "The");
        assert_eq!(capitalized.text, "тесты");
        assert!(capitalized.replacements.is_empty());
    }

    #[test]
    fn threshold_is_inclusive_and_blocks_weak_matches() {
        let low = cascade_text_with_threshold("клот", "Claude", 0.4);
        assert_eq!(low.text, "Claude");
        assert_eq!(low.replacements.len(), 1);

        let exact = cascade_text_with_threshold("клот", "Claude", 0.6);
        assert_eq!(exact.text, "Claude");

        let high = cascade_text_with_threshold("клот", "Claude", 0.7);
        assert_eq!(high.text, "клот");
        assert!(high.replacements.is_empty());
    }

    #[test]
    fn base_punctuation_and_whitespace_are_preserved() {
        let comma = cascade_text(
            "Используй апкид, пожалуйста!",
            "Используй AppKit, пожалуйста!",
        );
        assert_eq!(comma.text, "Используй AppKit, пожалуйста!");

        let brackets = cascade_text("(апкид)", "AppKit");
        assert_eq!(brackets.text, "(AppKit)");

        let whitespace = cascade_text("Строка:\n\tапкид  и ещё", "Строка:\n\tAppKit  и ещё");
        assert_eq!(whitespace.text, "Строка:\n\tAppKit  и ещё");

        let standalone = cascade_text("... апкид ...", "AppKit");
        assert_eq!(standalone.text, "... AppKit ...");
    }

    #[test]
    fn multi_word_spans_match() {
        let base_two_words = cascade_text("Открой ап кид сейчас", "Открой AppKit сейчас");
        assert_eq!(base_two_words.text, "Открой AppKit сейчас");
        assert_eq!(base_two_words.replacements.len(), 1);
        assert_eq!(base_two_words.replacements[0].base, "ап кид");
        assert_eq!(base_two_words.replacements[0].donor, "AppKit");

        let donor_two_words = cascade_text("Открой апкид сейчас", "Открой App Kit сейчас");
        assert_eq!(donor_two_words.text, "Открой App Kit сейчас");
        assert_eq!(donor_two_words.replacements.len(), 1);
        assert_eq!(donor_two_words.replacements[0].donor, "App Kit");
    }

    #[test]
    fn multi_word_donor_spans_do_not_swallow_neighboring_words() {
        let english_sentence = cascade_text(
            "Я использую апкид для разработки.",
            "I use AppKit for development.",
        );
        assert_eq!(english_sentence.text, "Я использую AppKit для разработки.");
        assert_eq!(english_sentence.replacements.len(), 1);
        assert_eq!(english_sentence.replacements[0].donor, "AppKit");

        let mixed = cascade_text(
            "Мы работаем с Промиус и Графана.",
            "We work with Prometheus and Grafana.",
        );
        assert_eq!(mixed.text, "Мы работаем с Prometheus и Grafana.");
        assert_eq!(mixed.replacements.len(), 2);
    }

    #[test]
    fn multiple_terms_are_replaced_independently() {
        let result = cascade_text("апкид и свифт", "AppKit и Swift");
        assert_eq!(result.text, "AppKit и Swift");
        assert_eq!(result.replacements.len(), 2);
    }

    #[test]
    fn empty_inputs_do_not_panic() {
        assert_eq!(
            cascade_text("", ""),
            CascadeResult {
                text: String::new(),
                replacements: Vec::new(),
            }
        );
        assert_eq!(cascade_text("", "AppKit").text, "");
        assert_eq!(cascade_text("Привет", "").text, "Привет");
        assert_eq!(cascade_text("   ", "AppKit").text, "   ");
        assert_eq!(sound_similarity("", ""), 1.0);
        assert_eq!(sound_similarity("", "AppKit"), 0.0);
    }

    #[test]
    fn phonetic_keys_match_english_reading_rules() {
        assert_eq!(phonetic_key("AppKit"), "апкит");
        assert_eq!(phonetic_key("апкид"), "апкид");
        assert_eq!(phonetic_key("Sweeft"), "свифт");
        assert_eq!(phonetic_key("Swift"), "свифт");
        assert_eq!(phonetic_key("Промиус"), "промиус");
        assert_eq!(phonetic_key("Prometheus"), "прометеус");
        assert_eq!(phonetic_key("Claude"), "клоде");
        assert_eq!(phonetic_key("Cloud"), "клуд");
        assert_eq!(phonetic_key("клот"), "клот");
        assert_eq!(phonetic_key("Xerox"), "ксерокс");
        assert_eq!(phonetic_key("JavaScript"), "джаваскрипт");
        assert_eq!(phonetic_key("Windows"), "виндовс");
        assert_eq!(phonetic_key("Linux"), "линукс");
        assert_eq!(phonetic_key("Chrome"), "чроме");
        assert_eq!(phonetic_key("ёж"), "еж");
        assert_eq!(phonetic_key("мышь"), "миш");
        assert_eq!(phonetic_key("App-Kit!"), "апкит");
        assert_eq!(phonetic_key("!!!"), "");
        assert_eq!(phonetic_key(""), "");
    }

    #[test]
    fn sound_similarity_uses_phonetic_keys() {
        assert_close(sound_similarity("апкид", "AppKit"), 0.8);
        assert_close(sound_similarity("Sweeft", "Swift"), 1.0);
        assert!(sound_similarity("Промиус", "Prometheus") >= 0.4);
        assert!(sound_similarity("клот", "Claude") >= 0.4);
        assert_close(
            sound_similarity("апкид", "AppKit"),
            sound_similarity("AppKit", "апкид"),
        );
    }

    #[test]
    fn handles_long_word_lists_without_panicking() {
        let base_words: Vec<String> = (0..1_100).map(|index| format!("база{index}")).collect();
        let donor_words: Vec<String> = (0..1_100).map(|index| format!("donor{index}")).collect();
        let base = base_words.join(" ");
        let donor = donor_words.join(" ");
        let result = cascade_text(&base, &donor);
        assert_eq!(result.text, base);
        assert!(result.replacements.is_empty());
    }

    #[test]
    fn alignment_chunks_cover_the_whole_long_input() {
        let base_words: Vec<String> = (0..3_000).map(|index| format!("b{index}")).collect();
        let donor_words: Vec<String> = (0..3_000).map(|index| format!("d{index}")).collect();
        let base_text = base_words.join(" ");
        let donor_text = donor_words.join(" ");
        let base = tokenize(&base_text);
        let donor = tokenize(&donor_text);
        let opcodes = diff_words(&base, &donor);
        let last = opcodes.last().expect("alignment must produce opcodes");
        assert_eq!(last.i2, base.len());
        assert_eq!(last.j2, donor.len());
    }
}
