---
name: knowledge-i18n-copy
description: UI copy conventions for a multilingual app. Use when writing, translating or reviewing UI copy and localized strings (Localizable.xcstrings, strings.xml, web i18n resources), and for "change this copy", "fill in the missing translations", "make the wording consistent", "how should this confirmation dialog read", "how should this error message read", "Title Case or sentence case".
---

# UI copy conventions

In every language, write so it reads smoothly, is understood in one pass, and is not wordy: cut what can be cut, but do
not give up the language's register or a sentence's completeness to save words. Descriptions, body text and hints finish
their sentences, with no slang and no unfinished fragments; title slots, buttons, labels, status values and input
placeholders can be fragments by nature, and follow their own subsections; buttons use short words.

Match the source language in the facts stated: the same amount of information (for what gives way when a control cannot
fit it, see "Register per language"), with the length following the language's register, and the sentence structure
following the target language's own UI idioms. **Do not carry the source language's sentence frame across word by word**
(the 「确认」 in the Chinese 「确认删除该文件？」 is a Chinese construction; de simply writes Diese Datei löschen?).
When reviewing, read every string through as a whole sentence and judge it against that language's row; do not just scan
for keywords.

The project's copy conventions, glossary, design system and "This project" section take precedence over the general
rules here. Defaults suit a typical consumer app. For a different audience, such as business or finance users, follow
the project's choices.

Record only project conventions the user has supplied or confirmed, including exceptions to these rules. Ask before
recording a pattern inferred from existing copy. Use the project's copy conventions document if it has one. Otherwise,
for a project installation, append each convention to `## This project` in every host's project copy of this skill,
creating the section at the end if needed. End each entry with "(the user's decision)". Reinstallation preserves this
section. For a user-level installation, ask where to record the convention and keep it out of this file.

When unsure, report back: stop, spell out what needs deciding (with the options) or what information is missing, together with what you have already found out, and let the recipient of the report (the user, or the dispatcher passing it on to the user) decide before going on; do not decide for yourself.

## Register per language

Write each language at the level the table below gives it; don't squeeze it down to the character count of Simplified's
short written-style sentences, and don't push it a notch toward officialese or honorifics for politeness. When a project
sets a more formal positioning, change only the address and the verb forms to that language's formal set (du → Sie,
tu → vous, tú → usted); the honorifics in the "Avoid" column then become usable, and the rest of "Avoid" stays. Within one
language, address and verb forms are never mixed.
When a control squeezes the length: first switch to a shorter idiomatic phrasing in that language, then fall back to an
abbreviation or a different word, and only last reduce how much information is given; never truncate, and never damage
the source language for this.

| Language | Default register | Avoid |
|---|---|---|
| zh-Hans | Short written-style sentences | Convoluted spoken phrasing, Japanese word order, the Japanese middle dot 「・」 |
| zh-Hant | Short sentences, Taiwan usage by default, 「你」 for the user; the same concepts as Simplified, worded with Traditional UI vocabulary | Simplified officialese, Simplified vocabulary carried over as is |
| en | Complete sentences with common contractions | — |
| ja | Sentences in です/ます | Stacked honorifics (させていただきます), plain form (〜かも) |
| ko | Statements in -(스)ㅂ니다 (없습니다), requests in 해 주세요 | 반말 |
| fr | vous, keep the ne of negation | Administrative tone (il convient de) |
| ru | вы (lowercase mid-sentence), simple verbs | Officialese (при осуществлении) |
| ar | Short Modern Standard Arabic sentences | Dialect, long classical sentences |
| id | Anda, short imperatives; keep Anda dapat | Formal words (mohon kesediaan) |
| hi | Everyday आप; keep the loanwords UIs commonly use (ऐप, कैमरा) | Purely literary Sanskritized Hindi |
| tr | Plain polite form (Silinemez) | Officialese suffixes (gerçekleştirilememektedir) |
| de | du, verbal sentences | Nominalized openings (Bei Aktivierung → Wenn du das einschaltest) |
| es | tú | — |
| it | tu | — |
| pt | Default Brazilian usage, address as você | Over-formal address such as o senhor |
| th | Omit the pronoun | ท่าน, ครับ / ค่ะ on every sentence |
| vi | Pronoun-less imperatives; keep bạn có thể where it means "you can" | bạn có thể or quý khách added only for politeness |

Buttons use the verb form the language's UIs conventionally use, not an honorific command to the user:

| Language | Button form | Examples |
|---|---|---|
| de, fr, es, pt, ru | Infinitive | Löschen, Supprimer, Eliminar, Apagar, Удалить |
| it | Second-person singular imperative | Elimina, Annulla |
| ja | Noun or short name | 削除, キャンセル; not 削除してください |
| ko | Noun | 삭제, 취소 |

When the user's gender is unknown, do not default adjectives and participles to the masculine (connecté, connesso,
conectado); prefer a gender-free construction (a noun, an infinitive, a different subject); where the language has no
such construction (ar, hi and the like), follow the idiom of its UI. Words that agree with a
noun agree with it in gender and number (invariati / invariate).

### Simplified Chinese

| Don't | Do |
|---|---|
| 这个文件删不掉 | 无法删除该文件 |
| 好的 | iOS 「好」, Android and web 「确定」 (each following the system dialog) |
| 用过 N 次, 使用 N 次 | 已使用 N 次; as a label, 「使用次数」 + the value |
| 第 1/共 2 件 | 第 1 件（共 2 件） |
| 先去…再删 | 请先… |
| 匹配 100% | 匹配度 100% |

「即可」 is short written style; keep it.

### Traditional Chinese

Do not carry over Simplified officialese:

| Don't | Do |
|---|---|
| 「該」 as a demonstrative (該檔案) | 此; leave the 「該」 in words such as 「應該」 alone |
| 屆時 | 到時 |
| 所限 | Spell the limit out |

Do not convert Simplified vocabulary straight into Traditional characters:

| Simplified | Traditional (Taiwan) |
|---|---|
| 文件 (a computer file) | 檔案 |
| 视频 | 影片 |
| 软件 | 軟體 |
| 默认 | 預設 |
| 网络 | 網路 |
| 信息 (information) | 資訊 |
| 信息, 消息 (a message) | 訊息 |
| 质量 | 品質 |
| 应用 (the app in general) | 應用程式 |

### English

| Case | How to write it |
|---|---|
| Common contractions | Use them, e.g. can't, don't, isn't, aren't, doesn't, didn't, it's, that's, there's, you're, won't, you'll, couldn't |
| Uncommon contractions | Don't use them: could've, it'll |
| Emphatic warnings, meaning only the sentence in a destructive confirmation that states the consequence | Don't contract: cannot, do not, it is |
| you have | Contract to you've only where the result is still English; You've more doesn't hold |
| Noun + verb | Don't contract onto the noun: the computer's not → the computer isn't; the possessive 's is unaffected |
| Object it + is | Don't contract to it's: The best way to find it is to ask them. |

A contraction replaces only the one word it stands for.

### Pitfalls in other languages

| Language | Rule |
|---|---|
| de | Lowercase sie means "she" or "they"; leave it |
| it | With tu, lowercase lei means "she"; leave it |
| it | Write a condition as a full conditional clause (Se inserisci di nuovo lo stesso nome, viene ricreato), not a gerund clause |
| th | For a short "can't", use verb + ไม่ได้ (ลบไม่ได้), not ไม่สามารถ…ได้; it can also close a causal sentence. ไม่ได้ before the verb means "didn't" (ไม่ได้ลบ) — don't put it on the wrong side |
| th | Where it would produce a doubled negation (…ที่ไม่ได้ใช้ไม่ได้), keep ไม่สามารถ…ได้; keep the positive สามารถ |
| ko | A particle after a placeholder is written with both forms: 을(를), 은(는), 이(가), 과(와), (으)로 |
| ru | For something impossible by ability or rule, use нельзя + infinitive; for an attempt that failed this time, Не удалось… (Не удалось удалить) |

## Text not held to the UI register

| Text | How to treat it |
|---|---|
| Voice assistant trigger phrases (Siri / Shortcuts / Google Assistant) | The user says them out loud and they are deliberately colloquial; exempt entirely |
| Legal text | No contractions, no rewriting into short UI sentences |
| Marketing and website promotion | A register of its own; passages shared with the UI still follow the UI register |

When the website or legal pages mention a name from the app's UI, copy the app's actual translation language by
language; when the app renames something, go back and sync it.

## Writing sentences

### Input placeholders

- The label gives the field name and indicates whether the field is optional. For fields other than search, choose
  the placeholder by what the user needs to know.

  | What the user needs to know | What to show | Example |
  |---|---|---|
  | What belongs here, when an example might suggest the wrong purpose or narrow the scope | One short sentence describing what to enter | Describe this project's environment on this machine |
  | A typical value, when the purpose and scope are already clear | A content example with the localized prefix below | Ex. Living room, bedroom |
  | The required format | A valid format example without a prefix in any language | `name@example.com` |
  | What happens if the field is left blank | The effective default, updated as the context changes, or a short description of the effect if there is no concrete value | Use the system language |

- Match examples to the field's purpose and keep examples in related fields consistent. Use these prefixes for
  content examples.

  | Language | Prefix | Example |
  |---|---|---|
  | zh-Hans, zh-Hant | 例如： | 例如：室外 |
  | ja | 例: (ASCII colon and space) | 例: 屋外 |
  | en | Ex. | Ex. Outside |
  | ko | 예: | 예: 실외 |
  | fr | Ex. : (narrow no-break space U+202F before the colon) | Ex. : Extérieur |
  | de | z. B. (no-break space) | z. B. Außen |
  | es | p. ej. | p. ej. exterior |
  | it | Es.: | Es.: Esterno |
  | pt | Ex.: | Ex.: Área externa |
  | ru | Например: | Например: снаружи |
  | ar | مثال: | مثال: بالخارج |
  | id | Misalnya: | Misalnya: Di luar |
  | hi | उदाहरण: | उदाहरण: बाहर |
  | tr | Örneğin: | Örneğin: Dışarıda |
  | th | เช่น | เช่น ข้างนอก |
  | vi | Ví dụ: | Ví dụ: Bên ngoài |

- Search fields take no example. Use the language's standard term (搜索 / 検索 / Search). If the surrounding area
  leaves the scope unclear, specify it in a visible label or the placeholder. Screen reader users must also be able
  to tell what is searched. Use a guiding question (找什么？ / What are you looking for?) only when search is the
  page's main action and the question fits at the narrowest supported width.

### Reference and scope

- Don't repeat an object the page has already scoped: on a page inside a team space, "all members" is enough; don't
  copy "all members of the team space" from the product docs. The title of a destructive confirmation is the exception;
  write it per "Destructive actions".
- When one sentence covers several cases, use that one sentence ("this project" rather than separate "your project /
  the team's project"); split it only when "this affects other people" and nothing else on the screen says so.
- In every language, avoid naming the app or making it the subject. State what happened directly (无法连接服务器)
  or omit the subject (Restart to finish updating). When the app itself is the object, use the language's usual
  generic term (重启应用 / Restart App). Use 「本应用」 only to distinguish it from another app.
  Give the name only when it conveys information the reader needs. Typically the reader must match it to a name
  elsewhere (a system settings entry, notification sender, menu-bar or notification-area icon tooltip and accessible
  name, or command name), or the name is itself the content (About item, window title, license statement, or a
  platform-defined menu item such as macOS Hide or Quit). Supply the name through a placeholder from a single
  source of truth. Never hard-code it.
- When a sentence mentions a UI name or permission name, quotes are consistent within the sentence: a single one gets
  none; several listed together all get quotes or none do. Names of user content such as file names are not governed by
  this. When quotes are used, use the language's quotation marks:

  | Language | Quotes |
  |---|---|
  | zh-Hans | “” |
  | zh-Hant, ja | 「」 |
  | en | “” |
  | fr | « », with narrow no-break spaces inside |
  | de | „“ |
  | ru | «» |
  | es, it, pt | As the project decides; “” by default |

### Destructive actions

Clear, delete, remove and discard are chosen by what the action actually does, not swapped by how light or heavy they
sound: clear = the contents are emptied, the container and its settings stay (contents that cannot come back are still
called clear; list in the consequence which contents were cleared); delete = the object is gone; remove = taken out of
here, still there at its origin; discard = giving up changes not yet saved.

- A description of an action states only the scope and consequence directly tied to this action; a button whose name says
  it all gets no description.
- Choose the sentence pattern by what is to be stated. A consequence does not repeat the action itself (「清除后，将删除…」
  is ill-formed). The patterns in the table are for Chinese; for other languages the same content takes that language's
  UI idiom.

  | Stating | Pattern |
  |---|---|
  | Consequence | After <action>, <consequence>. <Which things> are not affected. |
  | Scope | Only <action>… |

- "Not affected" lists the specific things one by one, not a vague word that can be misread; other languages use a
  phrasing of "these things remain":

  | Language | Write | Not |
  |---|---|---|
  | en | stay the same, are kept | unaffected |
  | de | bleiben unverändert | sind nicht betroffen |
  | it | restano invariati | non sono interessati |

- Don't write "cannot be undone" (the same in every language, en's can't be undone and the like) unless the app really
  has a recoverable deletion it needs to be distinguished from.

A confirmation dialog's title and its confirm button both use the action word on the button that triggered it, not a
synonym:

| Part | How to write it |
|---|---|
| Title | In Chinese 「确认<动作><对象>？」; in other languages, that language's action question; include the count or the name when there is one |
| Body, when the trigger already has a description stating this action's consequence | Omit it; don't restate that description |
| Body, when the trigger has no such description (swipe, menu item, toggle) | State the scope or consequence; omit it when there is nothing to state |
| Confirm button | When triggered by a toggle, name the knock-on consequence: 「关闭并清除」. Never "Yes / No" |

### Descriptions under toggles

The description changes with the toggle's state; one sentence does not try to explain both on and off:

| Toggle state | What the description says |
|---|---|
| Off | What happens once it is turned on |
| On | What is happening right now |

The destructive consequences of turning it off do not go into the description; the turn-off confirmation states them.

### Empty-state titles

A phrase-style empty-state title has no closing punctuation, in any language: No Activity Yet; Chinese and Japanese
likewise take no 「。」.

## Ellipsis

The ellipsis is always the single character `…` (U+2026), never three dots; Chinese also uses `…`, not 「……」.

The table below governs command copy only, meaning buttons and menu items that run something when tapped, the two
treated alike: judge by "after the tap, does the user still have to give another input", not by whether a window or
panel opens. iOS follows the table; on Android and the web, command copy takes no ellipsis by default. In-progress
states and status banners are not governed by this rule; every platform writes them per "In-progress states".

| After the tap | Ellipsis | Examples |
|---|---|---|
| The user must give another input or make a choice to decide what runs (asks where, what name, which one); a pure confirmation doesn't count | Add | 浏览…, 导出…, 重命名… |
| Takes effect immediately, or just jumps to another page, view or panel | Don't add | 保存, 删除, 查看详情, 设置 |

- The ellipsis belongs to the command itself and does not vary by language: if one language adds it, the same copy in
  every language adds it.

## In-progress states

This governs actions in progress: the one the user just triggered, and background tasks shown in a status banner or a status value.

- Chinese writes 「…中」 or 「正在…」; other languages use their own progressive form or a status noun, not a literal
  rendering of 「中」. Every language ends with an ellipsis (see "Ellipsis" for how to write it; exceptions below):

  | Language | Form | Example |
  |---|---|---|
  | zh | verb + 中, or 正在 + verb | 同步中…, 正在新建项目… |
  | ja | verb + 中 | 同期中… |
  | en | Present participle | Syncing… |
  | de | Passive progressive | Wird synchronisiert… |

- Write what is happening, not the button's own name:

  | Button | In progress |
  |---|---|
  | 新建项目 | 正在新建项目… |
  | 转为共享 | 转换中… |

- Each button in a group gets its own; they don't share a vague "Processing…".
- One with a determinate progress count takes no ellipsis (Uploading photos 3/5): the count already shows it is in
  progress.
- A button in progress keeps its visible text.

## Errors

- Always show a localized sentence the user can understand. The exception's own text (`message`,
  `localizedDescription` and the like) may never stand in for it.
- Each failure whose cause can be recognized gets its own copy; unrecognized ones get a generic sentence, which says
  "please try again". One with no retry on screen, or that truly cannot be retried (a one-time token, an expired link),
  gets a separate sentence that does not suggest retrying, with the title unchanged.
- A dialog title says clearly "what did not get done", one sentence per action, never a vague "Operation failed".
- en failure titles: Couldn't for an attempt that did not succeed; Can't for something the rules do not allow.
  Capitalization follows the title slot under "Capitalization".

- The body states the specific cause. Choose buttons by case:

  | Case | Buttons |
  |---|---|
  | Only a cause | One acknowledge button, named as the system dialog names it (for zh-Hans see the "Simplified Chinese" table) |
  | A cause with a way out the user can take in one tap | "Way out + Cancel" |

- A load failure may never be expressed through an empty state ("No records yet" or a reading of 0): write "Couldn't
  load" + the cause + "Try Again".

## Parentheses and spaces

Actual values and format examples in input placeholders keep the punctuation and spacing the field accepts.
The rules below do not apply to them.

- Chinese and Japanese use full-width parentheses （）, with no space outside: 第 3 件（共 5 件）, 按年（省 20%）.
  A project may switch Chinese to half-width; see below.
- A project that switches to half-width parentheses uses half-width throughout, never mixed with full-width. Spacing
  outside them depends on the language:

  | Language | Outside, next to Han characters | Outside, next to Latin text, digits or a placeholder |
  |---|---|---|
  | zh-Hans | No space: 联系人(%ld) | One half-width space: Microsoft Excel (XLSX) |
  | zh-Hant | One half-width space: 聯絡人 (%ld) | One half-width space |
  | ja | No half-width rule; use full-width | — |

- Other languages use half-width `()`, with one half-width space between them and the adjacent text outside, none
  inside.
- Add no space where the outside is at the very start or end of the string, next to the language's own sentence
  punctuation (。，、 and , . ; : ? !), or where a space is already there.
- Korean particles attach directly to the parenthesis or quote: AI 스위치 (%1$s)을(를); “%1$s”을(를).
- The parenthesis goes into the placeholder-bearing key together with the copy it belongs to (联系人（%ld）), not
  concatenated in code: a concatenated literal is shared by all languages, and full-width versus half-width and spacing
  cannot be written right per language.
- Language-specific punctuation:

  | Language | Rule |
  |---|---|
  | fr | A narrow no-break space (U+202F) before : ; ! ? and %; capital letters keep their accents (Échec) |
  | es | Questions and exclamations take the opening ¿ ¡ |
  | ar | Question mark ؟, comma ،; write parentheses as plain () and leave mirroring to the bidi algorithm; never hand-write reversed parentheses |

- In Japanese, by default no space goes between an ASCII word and kana or kanji: Apple IDを作成, アカウントID. A
  project that adopts the half-width-space style (ID を表示, テナント ID) uses it throughout, never mixed.

## Capitalization

In languages with case, the text's **role** in the UI determines capitalization. In input placeholders, preserve
the original case of actual values and format examples. On every platform, follow the "Input placeholders" table
for the case of content examples and their prefixes.

### Android, web and Windows

Sentence case throughout, whether an element name or a complete sentence: Android follows Material, Windows follows
Microsoft's Windows design guidance, and the web does so by default.

### iOS and macOS menus

Follows the title-style capitalization of the Apple Style Guide, with word choice taken from Apple's own iOS
localization for that language. macOS menus (the application menu, the menu-bar icon's menu, context menus, Dock menus)
are judged by the table below too.

| Role | Capitalization |
|---|---|
| UI element names: navigation titles, buttons, menu items, segmented controls, tabs, list rows and toggle labels (when phrases), section headers, App Intent titles | Title Case |
| Fragments or short sentences with no closing punctuation in a title slot (alert, banner, empty state, sheet, upsell) | Title Case (iCloud Storage Is Full) |
| Fragment questions | Title Case (Delete Note?) |
| Complete-sentence titles with closing punctuation (including several sentences), and complete questions (Are you sure you want to…?) | Sentence case; prefer a fragment question for a confirmation title |
| Button in-progress states, badges, tags, status capsules, readout values and status values | Title Case (Loading Plans…, Not Connected) |
| Complete sentences: descriptions, body text, footers, screen-reader labels, and list rows and toggle labels that are themselves complete sentences | Sentence case |
| Plural and substitution branches within one key | Follow the sentence they are in |

Title Case words per language:

| Language | Lowercase | Easily misjudged, actually capitalized | First and last word |
|---|---|---|---|
| en | Articles, coordinating conjunctions (and, but, or, nor), prepositions of four letters or fewer (such as to, at, by, for, in, of, off, on, out, up, via, from, into, onto, over, with, per) and as | Prepositions of five letters or more (About, Between, Through), subordinating conjunctions (If, When, Because), particles of phrasal verbs (Turn Off, Sign In) | Capitalized |
| id | dan, atau, di, ke, dari, untuk, yang, dengan, dalam, pada, secara, hingga, sampai, tentang, per, oleh | tanpa, antara | Capitalized |
| pt | a, o, os, as, de, da, do, das, dos, e, em, no, na, nos, nas, ou, para, com, ao, à, um, uma, por, pelo, pela, pelos, pelas, até, sem, sobre, que, and contractions like desta / nesta / deste / neste | entre, contra, após | Capitalized |
| tr | Only ve, ile, veya, yahut, and the separately written clitics and question particles de, da, ki, ya (including ya da), mı, mi, mu, mü; an attached -de, -da, -ki is part of the word and is not split off | Other postpositions: için, kadar, gibi | Separately written clitics and question particles stay lowercase even first or last |

- de, fr, es, it, vi, ru and the other languages with case: use sentence case as Apple does, not Title Case.
- Words not in the table are always capitalized. Exception: in id and pt, a preposition not in the table with no
  sample in Apple's localization is lowercased, but the words in the "easily misjudged, actually capitalized" column
  are always capitalized; tr has no such exception and recognizes only the list above (TDK Yazım Kılavuzu, "Büyük
  harflerin kullanıldığı yerler").
- en hyphenated compounds capitalize the second part (Add-On, Follow-Up, %lld-Day), except Built-in and Plug-in; in id
  and pt each part is judged on its own.

### General

- Text inside parentheses is judged by its own role in the UI; being in parentheses does not change it.
- A contraction takes the case of the word it replaces; don't lowercase the whole string (write Couldn't, Don't in a
  Title Case element).
- tr case conversion uses the tr-TR mapping: i ↔ İ, ı ↔ I, not the default Unicode conversion.
- Write preset confirmation words in all caps in languages with case. Preserve names and other actual values
  the user must type exactly. Update the word in the prompt and the word checked against the input together.
  Changing only one prevents confirmation in that language.
- These do not change with the rules:

  | Kind | Examples |
  |---|---|
  | Brands and abbreviations | iCloud, AI, API, URL |
  | Plan names | — |
  | Official names of system permissions and system screens, exactly as the system writes them | Motion & Fitness, Settings |
  | Default data names, legal document names | — |
  | Capitalization required by grammar | German nouns, Indonesian Anda |

## Terminology

- One thing has one word across the whole app. When renaming, find every key that refers to the concept across the whole
  app, not just the current page, and not only by searching the source language (Chinese often drops the noun and keeps
  only the measure word, as in 「N 条」).
- When a page shows several things that one short name could refer to, use the full name; only a page about a single
  kind of object uses the short name.
- Two easily confused concepts (such as a storage limit and a monthly quota) get two distinct words in every language;
  neither side borrows the other's word.
- The UI never shows implementation terms (token, database names and the like); use units and names the user
  understands.

## Changing existing copy

When changing source text, judge by the old translations: if every language's old translation still holds under the new
source text, it is polish; if any language's does not (the facts are wrong or one thing is missing), the meaning has
changed.

| Case | What to do |
|---|---|
| The source text stays, only one language's translation needs changing | Change that language directly and leave the others alone |
| Source text polish | Keep the original key; the source language shows the new source text, the other languages keep their old translations and keep showing them, and the key is marked for re-review |
| The meaning changed | Use a new key and don't overwrite the old one; every language is retranslated, and the old sentence does not stay in the UI |

- A new key is given in every language the project supports, none left empty.
- Before deleting a key, confirm there is no reference that code search cannot find, such as a key name built at runtime
  or sent down by the server; if you cannot confirm, keep it and report: a wrongly deleted key shows the key name in the
  UI and the build does not report it.

- When only some uses of a shared key need changing, move those uses to a new key and leave the rest on the original:
  changing the original key directly affects every use.

- Don't rename keys for tidiness: translations are matched by key, and changing one makes every language fail to match.
  Where the key is the source text's wording (iOS `String(localized: "Delete File")` and the like), changing the source
  text is changing the key: for polish keep the original key and put the new source text in the default value
  (`defaultValue:`).

## Across platforms

- One feature uses the same wording and the same level of detail on every platform (iOS, Android, web; for what gives
  way when a control cannot fit it, see "Register per language"), with section headers and descriptions present or
  absent alike; only a feature some platform lacks gets wording of its own. Capitalization, ellipsis, system dialog
  names and platform-specific names (the system's "Settings" and the like) follow each platform's rules; word-for-word
  identity is not required.
- When syncing from one platform to another, first check that the facts in the sentence hold on the target platform
  (permission items, whether the feature exists), and fix grammar errors in the source on the source first.
- A sentence that points at a control on this platform uses that control's existing translated name on this platform.
- In an RTL language (ar and so on), when a placeholder carries LTR content (a file name, URL, path, version number, a
  number with a Latin unit), wrap it in FSI / PDI (U+2068 / U+2069) or the platform's bidi isolation API: the bidi
  algorithm alone will misplace the adjacent spaces, parentheses and digits.
- Placeholder syntax follows each platform. A string with two or more placeholders must number them (iOS `%1$@`,
  Android `%1$s`; the web uses ICU named arguments) so translations can reorder them.
- The count, names and types of placeholders (`%@`, `%d`, `%s`, ICU named-argument names) are identical in every
  language and the source language, counted over the whole key (a plural branch that corresponds to a single number may
  omit the count placeholder); only the order may change, and named arguments' names are not translated: getting
  this wrong crashes or shows a wrong value in that one language only.
- A sentence is one key with placeholders; don't concatenate sentence fragments in code: a concatenated sentence breaks
  on ko particles, de cases, tr vowel harmony and ja word order. Only independent phrases (labels, buttons) get their
  own keys.
- An independent phrase that has only one meaning in the same context across the whole app becomes a shared key; a
  word interpreted differently in different business scenarios gets a separate key per scenario. Different contexts
  (such as an action and a state) are different keys anyway.
- Give plurals all of the language's CLDR categories, not just one / other. A branch that covers more than one number
  writes the count with a placeholder, not a hard-coded 1 or this: ru's one also covers 21, 31, and fr's one also covers
  0. When exactly one value (0, 1) needs its own handling, use a separate key or ICU `=0`, `=1`, not the zero category:
  Android ignores a zero branch in languages that have no zero category (en and the like).
- In Android strings, write an apostrophe as `\'` and a double quote as `\"` (aapt resource escaping); don't add another
  layer of backslashes, or they show up in the UI.
- An Android string that must keep leading or trailing spaces is wrapped whole in double quotes, or the spaces are
  written as `\u0020`: a bare space is eaten by aapt.
- In formatted strings and ICU copy, syntax characters to be displayed literally are escaped per that format (`%%`,
  `'{'`); in ICU an apostrophe right next to `{` is read as the start of an escape, so write l'{name} as l''{name} or use
  the typographic apostrophe ’.
- Markup inside a string (HTML, ICU, `<xliff:g>`, Markdown), attribute names and character entities are not translated,
  added or removed, and move only as a whole with the word order; the visible text inside the markup is localized as
  usual.
- Except for fixed format examples in input placeholders, insert numbers, dates, times, currencies and measurements
  through placeholders using the platform's formatters. Format dynamic defaults as the field accepts them. Only
  typography such as spacing before a unit or percent sign belongs in language-specific copy conventions.

## This project

- **Languages**: 17 languages — `ar`, `de`, `en`, `es`, `fr`, `hi`, `id`, `it`, `ja`, `ko`, `pt`, `ru`, `th`, `tr`,
  `vi`, `zh-CN` (Simplified), `zh-TW` (Traditional); all 17 have complete catalogs, the iOS app's included (its
  catalogs use Apple's tags `zh-Hans` and `zh-Hant`).
  (`packages/ui/src/i18n/languages.ts`; `docs/product/language.md`, "What is translated so far";
  `apps/ios/App/Localizable.xcstrings`, `apps/ios/App/InfoPlist.xcstrings`)
- **Chinese tags**: the generic sections' `zh-Hans` and `zh-Hant` mean this project's `zh-CN` and `zh-TW`; the iOS
  app's String Catalogs use `zh-Hans` and `zh-Hant` themselves. (`docs/structure/ios.md`, "Strings")
- **Catalogs**: English is the source and fallback. For UI, provider and native catalog locations, message boundaries
  and sentence separators, see `docs/standards/i18n-in-code.md`, "General principles", "What is translated, and where
  it lives" and "Looking messages up", and `docs/product/language.md`, "The offered languages".
- **iOS catalogs**: the iOS app has English as the source language and follows the UI's copy rules.
  `apps/ios/App/Localizable.xcstrings` holds the strings only the app has, written and translated there;
  `apps/ios/App/InfoPlist.xcstrings` holds the Info.plist's purpose strings. A string the app shares with the UI is
  not written in either: `apps/ios/Localization/shared-keys.json` names the UI catalog keys that are generated into
  the app's `Shared.xcstrings`, so such a string is changed in the UI's catalogs and never in the app.
  (`docs/structure/ios.md`, "Strings")
- **Glossary**: zh-CN follows Apple's zh-Hans macOS terminology with the fixed terms 工作区 workspace, 会话 session,
  调度会话 hub session, 项目会话 project session, 智能体 agent, 移交 handoff, 转移 transfer (of branches, process
  trees or a parent), one half-width space between Chinese and Latin text,
  numbers or placeholders, and full-width punctuation in Chinese sentences, parentheses included (`（{detail}）`).
  (`packages/ui/src/i18n/messages/zh-CN.ts`, the catalog's doc comment)
  - An agent that another agent starts (a subagent) is 子智能体 in zh-CN and 子代理程式 in zh-TW; 智能体 and 代理程式 alone
    name only the agents the application runs. (the user's decision)
  - A Codex account's usage limit resets follow Codex's own wording rather than terms of our own: "usage limit
    reset(s)" for the credit, "Redeem reset" for the command and the confirmation's title, "Use reset" for its Confirm,
    "Usage reset" once used; zh-CN 用量限额重置, 兑换重置, 使用重置, 用量已重置. The title and Confirm deliberately use
    different verbs, as Codex does, overriding the "Destructive actions" rule above that they share the trigger's
    word. (the user's decision; `packages/ui/src/i18n/messages/en.ts`, `quota.resetCredits`)
- **Conversation view**: the session's agent terminal is the "conversation view" in copy (zh-CN 对话视窗, zh-TW 對話視窗,
  and one natural term per language); "terminal" names the terminals of the Terminal panel and a terminal in general (the
  system terminal, "a plain terminal"). A string both views show (disconnected, reconnecting, terminal input, copy and
  paste) keeps "terminal". Provider modules' copy (`packages/ui/src/providers/`) follows the same rule, in every language
  a module carries. Code identifiers and code comments keep "terminal". (the user's decision)
- **Prompts and requests**: three things English may all call a prompt or a request each have a noun of their own in
  every language, never shared: the user's prompt (what is sent to the agent as a turn), a prompt the agent is waiting
  on (a permission prompt or a question in its conversation view, `Session.interaction`), and a session request (a session
  asking for another session to be started). A session request is always qualified as one, never a bare "request". A
  compound that names its kind (权限提示 permission prompt, 系统提示 a system's prompt, 提示符 the shell prompt) is not
  either sense and keeps its own word.

  | Language | The user's prompt | A prompt the agent is waiting on | A session request |
  |---|---|---|---|
  | zh-CN | 提示词 (发送提示词) | 询问 (回应询问) | 会话请求 (新建会话请求) |
  | zh-TW | 提示詞 (傳送提示詞) | 詢問 (回應詢問) | 工作階段請求 |
  | ja | プロンプト (プロンプトを送信) | 問いかけ (問いかけに回答) | セッションのリクエスト |
  | ko | 프롬프트 (프롬프트를 보내다) | 요청 (요청에 답하다) | 세션 요청 |

  提示词 / 提示詞 is the established word for what is sent to a model; 询问 / 詢問 and 問いかけ cover both a permission
  prompt and a question the agent asks, where 确认 or 確認 would fit only the first and 问题 or 質問 only the second; ja
  keeps プロンプト, the established word, for the user's prompt. (the user's decision; `packages/ui/src/i18n/messages/`
  `zh-CN.ts`, `zh-TW.ts`, `ja.ts`, `ko.ts`: `daemon.queued_messages_lost.*`, `daemon.interaction_*`,
  `settings.autoApproveSession.label`)
- **App name**: copy writes the product name as `{appName}`, never a literal, and never translates it.
- **Naming the application**: the naming rule under "Reference and scope" applies in every catalog alike; what is
  specific here is where this app's name stays: an entry in a system settings list (privacy permissions, login items), a
  notification's sender, the command `octoboardd`, the tooltip and accessible name of the icon in the system's shared
  menu bar or notification area, the About dialog and About item, the window title, the license statement, and the
  platform's fixed application-menu items (macOS Hide and Quit). Being set beside other software (an agent, a browser,
  the system's own settings, a server) or another computer's copy of the application is not by itself a reason to name
  it: "the agent refused a message the app wrote" and "the app is not running on that computer" take the generic
  reference. A new action that names the application, such as a menu item, takes the generic form ("Restart App",
  重启应用). The daemon is "the daemon", and a command names its executable. (the user's decision)
- **Machine and platform perspective**: wording holds both in the desktop app and in a browser connected to a server.
  Describe the operation, scope or consequence without saying where a service runs when that does not help the user
  act. When location matters, tell the environment where sessions run (installation and project-directory
  instructions) from the interface the user is viewing (clipboard, downloads, notifications, keyboard-shortcut
  preferences); never an unqualified "this machine" or "your device" for server-side files or tools. A section that
  exists only in the desktop window (Access) may say "this computer"; a workspace memory entry's "This machine only" means
  the machine running the daemon, where the workspace lives (the user's decision), and project memory, whose project may
  be on a remote host, says "the machine the project is on". Every translation keeps the same scope.
- **Capitalization**: the UI, the web UI and the native iOS app alike, uses sentence case (Close sessions, Try again),
  so the iOS app does not follow the Title Case rules under "iOS" above. The macOS menus, the application menu and the
  menu-bar icon's menu, are Title Case throughout (Hide Others, Select All, Quit Completely, Open Board), readouts and
  notes in them included (a quota row, "No Sessions to Show"), as "iOS and macOS menus" above says, except that a
  relative time the platform's formatter produces ("1 minute ago" in "Updated 1 minute ago", from `Intl`) keeps the
  formatter's case, and only the copy around it is Title Case; the Windows notification-area flyout and the Linux popup
  take sentence case like the rest of the UI (the generic text covers Windows and says nothing of Linux). In Title Case
  the first word after a colon counts as a first word ("⚠︎ Out of Date: The Last Read Failed", pt "Desatualizado: A
  Última Consulta Falhou"). (the user's decision; `packages/ui/src/i18n/messages/en.ts`;
  `apps/ios/App/Localizable.xcstrings`)
- **Ellipsis**: this replaces the command guidance under "Ellipsis" above — its criterion, its platform defaults and its
  table, examples included; the U+2026 character and the same-in-every-language bullet still apply. A command in the
  window — a button or menu item — takes a trailing ellipsis only when it opens a place holding several further
  choices that the command itself leaves open, so what the user goes on to do there cannot be told from the command: a
  visible Settings… that opens every settings page (the window has none today; the rail's Settings button is
  icon-only). Every other command takes none: one with a single purpose, whatever it opens — a dialog or a flow of
  several, a chooser, a form, a confirmation, a submenu (Rename, Export, Import, Add agent, Choose file, Grant) — and one
  that opens settings scoped to one thing or lands on one section, whose purpose is already settled (Workspace settings,
  Project settings, Manage accounts). A label read only as an accessible name or tooltip takes none. The macOS
  application menu follows Apple's convention throughout, and in-progress text and the menu bar's "N more…" line keep
  their own. (the user's decision; `packages/ui/src/i18n/messages/en.ts`)
- **en contractions**: the en catalog uses no contractions — could not, is not, does not — overriding the default
  register above; keep new strings consistent with it. (`packages/ui/src/i18n/messages/en.ts`)
- **A name is mentioned once per screen**: within one dialog, panel or other single view, the name of a user's own
  thing — a session's title, a project, an account, a branch, a path — appears once, normally as the chip in the
  sentence that introduces it (a dialog's subject sentence; its title names nothing, per "A dialog's title" in
  `docs/product/dialogs.md`). Everything after refers to it by pronoun or by role: it, the session, the owner (它、该会话、
  所有者). A session title can run to a paragraph, so each repeat costs the reader a line. Repeat the name only when a
  pronoun or role would be ambiguous — two things of the same kind on the screen that the sentence must tell apart — and
  never just to restate what an earlier sentence already named. This narrows "Reference and scope" above for this
  project. (the user's decision)
- **Input placeholders**: `docs/standards/ui.md`, "Fields and choices", takes precedence over "Input placeholders".
  Every editable text input has a non-empty placeholder even when a value hides it. Report page fields are exempt
  (`docs/product/report-page-components.md`, "Pages stored with a form"). A placeholder is a hint. Keep the label,
  accessible name, description and validation independent of it and never prefill the field with the hint.
  - Free text takes a short, direct request for the intended content. This includes required and optional names,
    descriptions, instructions, memory entries and the session composer. Omit content examples even when the
    purpose is clear. Keep the label, placeholder and hint complementary.
  - When blank selects a default, show only the effective value, without a prefix. Update it with context, such as
    the project name for a session title or the directory or repository name for a project. Name an inherited
    setting or retained value when it applies. Never show one shared default for a batch with per-item defaults.
  - Only a required format warrants an example. A familiar format such as a URL stands alone. For special syntax
    that needs an introduction, use the localized `common.example` prefix. This is a project exception to the
    unprefixed format rule. (`docs/standards/ui-accessibility.md`, "Text direction",
    `packages/ui/src/settings/extensions/ImportMcpJsonDialog.tsx`)
  - Without a visible label, name the syntax field and show an example the daemon accepts ("File mask, such as
    `*.ts, !*.test.ts`"). Keep the entire example visible at every supported width in every language and put the
    remaining guidance in the description. (`docs/product/finding-in-files.md`, "The file mask")
  - A multi-value input names the empty state ("No tags") and invites another entry once the list has an item
    ("Add a tag"). (`packages/ui/src/i18n/messages/en.ts`, `dialog.project.noTags` and `dialog.project.addTag`)
  - Search, filter and find fields always use `common.search` ("Search", zh-CN 搜索), without an example, default or
    guiding question. Give the scope in the accessible label ("Search settings"). If the surroundings leave it
    unclear, also use a visible label. (`packages/ui/src/i18n/messages/en.ts`, `common.search`)
- **Empty-state copy**: an empty state's title carries no punctuation at all, a comma inside it included, which is
  stricter than the "Empty-state titles" rule above; what the title cannot hold goes in the line under it, and a
  state said in one breath somewhere else — a notice over content shown anyway, a live region speaking for a panel
  hidden from screen readers — is a `.sentence` message of its own rather than the two joined in code.
- **Loading text with a trailing indicator**: a loading status with a spinner, waiting arc or rotating refresh icon
  right after its text takes no trailing ellipsis, in any language (the account MCP dialog's refreshing status); a
  select whose value and loading indicator sit at opposite ends keeps its "Loading…". (the user's decision)
- **Changing existing copy**: before shortening or replacing a message, grep the catalog for the fact it carries and
  read the product doc of the surface: a clause may be the UI's only statement of a fact; keep it, or move it into copy
  the surface shows anyway.
- **Per-language rules beyond the generic tables**: these extend "Register per language" (its "Button form" column),
  "Simplified Chinese" and "Pitfalls in other languages" above.
  - ko: requests use 해 주세요 only in explanatory sentences, never on a button (buttons are nouns, per the "Button form"
    column of the "Register per language" table). Statements already in -습니다 are not converted wholesale to 해요체.
    Keep the spaces Korean spacing rules require (할 수 없습니다, not 할수없습니다).
  - de: when switching to du, change by case: nominative Sie → du, accusative Sie → dich, dative Ihnen → dir,
    possessive Ihr- → dein- (with endings: Ihre → deine, Ihren → deinen). This adds to the de row of "Pitfalls in other
    languages" (lowercase sie means "she" or "they"; leave it).
  - it: with Lei, the formal pronoun is capitalized. This adds to the it row of "Pitfalls in other languages" (with tu,
    lowercase lei means "she"; leave it).
  - id: the prepositions di and ke are written apart from the noun (di rumah); as prefixes they are joined (dihapus).
  - zh-CN: add 要删除吗？ → 确认删除该文件？ to the "Simplified Chinese" table's Don't / Do pairs.

  (the user's decision)
- **Grammatically required contractions**: the contraction table under "English" is en-only, but these preposition +
  article contractions are grammatically required in fr, pt, it, de and es; they are not abbreviations to expand, so
  keep them in the language's copy even where the en rules forbid contracting.

  | Language | Keep |
  |---|---|
  | fr | du, des, au, aux |
  | pt | do, da, dos, das, no, na, nos, nas, ao, à, pelo, pela |
  | it | The full set of preposition + article: del, al, dal, nel, sul, della, nella and so on |
  | de | am, im, beim, vom, zum, zur, ans, ins |
  | es | del, al; the pronoun él does not contract (de él, a él) |

  (the user's decision)
- **Confirmation and error copy**: these add to "Destructive actions", "In-progress states" and "Errors" above.
  - A confirmation body that has to say what is not affected first says what is removed; it does not open with
    "<X> is not affected". The "Consequence" row of the pattern table under "Destructive actions" is scoped to Chinese;
    this extends it to every language.
  - An error alert states the error and its cause, and nothing unrelated to it: no guidance that assumes what the
    user wants to do instead (removing without the option they chose, choosing another folder), and no step that
    does not follow from the cause itself. A confirmation, by contrast, may say how to proceed, such as what has to
    happen first for its disabled confirm button to become available.
  - An error with a way out plus Cancel makes the way out the default action.
  - A button never takes in-progress text, so "In-progress states" applies to status lines and banners only (the
    button side is `docs/standards/ui.md`, "Buttons").

  (the user's decision)
- **Destructive confirmations**: the optional control under a confirmation's message settles what Confirm does rather
  than gating it, so the Confirm label and the control's own label must each read correctly with the control left
  untouched. (`packages/ui/src/components/dialog/ConfirmDialog.tsx`)
