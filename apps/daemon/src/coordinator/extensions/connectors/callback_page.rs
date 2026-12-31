//! The page the browser lands on when an OAuth sign-in comes back to the loopback address: a page
//! saying whether Octoboard is signed in, in the language the user chose for the interface.
//!
//! The wording is a small table here rather than catalog copy, since the page is served by the
//! daemon to a browser, where no client catalog is at hand. The table has one row per language of
//! `crate::interface_language`; a language without a row, or none chosen, gets English. Everything
//! is inline (the icon is a data URI, the styles and glyphs are in the page), so the page asks for
//! nothing and runs no script.
//!
//! The table's terms are those of the UI's catalogs. A `platformTerms.ts` word is chosen by the
//! daemon's host system (the browser runs there), and the direction is the one `languages.ts`
//! gives; `crate::interface_language` has one entry per tag of `languages.ts`.

use axum::response::Html;
use base64::Engine;

/// The app icon shown on top of the page.
const ICON: &[u8] = include_bytes!("../../../../../desktop/src-tauri/icons/128x128.png");

/// How a sign-in that came back ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Outcome {
    SignedIn,
    /// The server's address changed while the browser was away, so the sign-in was not kept.
    AddressMoved,
    Failed,
    /// The browser came back with another sign-in's answer, which this one goes on waiting past.
    NotThisSignIn,
    /// This sign-in's answer already came back and ended it.
    AlreadyEnded,
}

/// The words of one language; `{name}` is the connector or server, `{app}` the product, and `{window}`
/// and `{windowAcc}` (Japanese and Korean only) the host system's word for a window, plain and as an object.
struct Words {
    signed_in_title: &'static str,
    signed_in_line: &'static str,
    moved_title: &'static str,
    moved_line: &'static str,
    failed_title: &'static str,
    failed_line: &'static str,
    other_title: &'static str,
    other_line: &'static str,
    ended_title: &'static str,
    ended_line: &'static str,
}

const ENGLISH: Words = Words {
    signed_in_title: "Signed in to {name}",
    signed_in_line: "You can close this window and go back to {app}.",
    moved_title: "Sign-in not kept",
    moved_line:
        "The address of {name} changed while you signed in. Start the sign-in again in {app}.",
    failed_title: "Could not sign in to {name}",
    failed_line: "Go back to {app} to try again.",
    other_title: "Not the sign-in {app} is waiting for",
    other_line: "This result belongs to a different sign-in. Start the sign-in again in {app}.",
    ended_title: "Sign-in already ended",
    ended_line: "This sign-in has already ended. Go back to {app} to start a new one.",
};

/// Each language's tag (as in `crate::interface_language`) and its words. The terms for signing in follow
/// the interface catalogs' (`settings.extensions.connector.signIn.*`): authorizing, in every language but English.
const WORDS: &[(&str, Words)] = &[
    (
        "ar",
        Words {
            signed_in_title: "تم تفويض {name}",
            signed_in_line: "يمكنك إغلاق هذه النافذة والعودة إلى {app}.",
            moved_title: "لم يُحفظ التفويض",
            moved_line: "تغيّر عنوان {name} أثناء التفويض. ابدأ التفويض من جديد في {app}.",
            failed_title: "تعذّر تفويض {name}",
            failed_line: "عد إلى {app} للمحاولة مرة أخرى.",
            other_title: "ليس التفويض الذي ينتظره {app}",
            other_line: "تعود هذه النتيجة إلى عملية تفويض أخرى. ابدأ التفويض من جديد في {app}.",
            ended_title: "انتهى التفويض بالفعل",
            ended_line: "انتهى هذا التفويض بالفعل. عد إلى {app} لبدء تفويض جديد.",
        },
    ),
    (
        "de",
        Words {
            signed_in_title: "{name} autorisiert",
            signed_in_line: "Du kannst dieses Fenster schließen und zu {app} zurückkehren.",
            moved_title: "Autorisierung nicht übernommen",
            moved_line: "Die Adresse von {name} hat sich während der Autorisierung geändert. Starte die Autorisierung in {app} neu.",
            failed_title: "{name} konnte nicht autorisiert werden",
            failed_line: "Geh zurück zu {app} und versuche es erneut.",
            other_title: "Nicht die Autorisierung, auf die {app} wartet",
            other_line: "Dieses Ergebnis gehört zu einer anderen Autorisierung. Starte die Autorisierung in {app} neu.",
            ended_title: "Autorisierung bereits beendet",
            ended_line: "Diese Autorisierung ist bereits beendet. Geh zurück zu {app}, um eine neue zu starten.",
        },
    ),
    ("en", ENGLISH),
    (
        "es",
        Words {
            signed_in_title: "{name} autorizado",
            signed_in_line: "Puedes cerrar esta ventana y volver a {app}.",
            moved_title: "Autorización no guardada",
            moved_line: "La dirección de {name} cambió durante la autorización. Vuelve a autorizar en {app}.",
            failed_title: "No se pudo autorizar {name}",
            failed_line: "Vuelve a {app} para intentarlo de nuevo.",
            other_title: "No es la autorización que espera {app}",
            other_line: "Este resultado es de otra autorización. Vuelve a autorizar en {app}.",
            ended_title: "Autorización ya finalizada",
            ended_line: "Esta autorización ya ha finalizado. Vuelve a {app} para iniciar una nueva.",
        },
    ),
    (
        "fr",
        Words {
            signed_in_title: "{name} autorisé",
            signed_in_line: "Vous pouvez fermer cette fenêtre et revenir dans {app}.",
            moved_title: "Autorisation non conservée",
            moved_line: "L’adresse de {name} a changé pendant l’autorisation. Relancez l’autorisation dans {app}.",
            failed_title: "Impossible d’autoriser {name}",
            failed_line: "Revenez dans {app} pour réessayer.",
            other_title: "Ce n’est pas l’autorisation qu’{app} attend",
            other_line: "Ce résultat appartient à une autre autorisation. Relancez l’autorisation dans {app}.",
            ended_title: "Autorisation déjà terminée",
            ended_line: "Cette autorisation est déjà terminée. Revenez dans {app} pour en lancer une nouvelle.",
        },
    ),
    (
        "hi",
        Words {
            signed_in_title: "{name} को अनुमति दी गई",
            signed_in_line: "आप यह विंडो बंद करके {app} पर लौट सकते हैं।",
            moved_title: "अनुमति सहेजी नहीं गई",
            moved_line: "अनुमति देने के दौरान {name} का पता बदल गया। {app} में अनुमति फिर से दें।",
            failed_title: "{name} को अनुमति नहीं दी जा सकी",
            failed_line: "फिर से कोशिश करने के लिए {app} पर लौटें।",
            other_title: "यह वह अनुमति नहीं है जिसका {app} इंतज़ार कर रहा है",
            other_line: "यह नतीजा किसी दूसरी अनुमति का है। {app} में अनुमति फिर से दें।",
            ended_title: "अनुमति की प्रक्रिया पहले ही समाप्त हो चुकी है",
            ended_line: "यह अनुमति पहले ही समाप्त हो चुकी है। नई अनुमति देने के लिए {app} पर लौटें।",
        },
    ),
    (
        "id",
        Words {
            signed_in_title: "{name} diotorisasi",
            signed_in_line: "Anda dapat menutup jendela ini dan kembali ke {app}.",
            moved_title: "Otorisasi tidak disimpan",
            moved_line: "Alamat {name} berubah saat otorisasi. Mulai lagi otorisasi di {app}.",
            failed_title: "Tidak dapat mengotorisasi {name}",
            failed_line: "Kembali ke {app} untuk mencoba lagi.",
            other_title: "Bukan otorisasi yang ditunggu {app}",
            other_line: "Hasil ini milik otorisasi lain. Mulai lagi otorisasi di {app}.",
            ended_title: "Otorisasi sudah berakhir",
            ended_line: "Otorisasi ini sudah berakhir. Kembali ke {app} untuk memulai yang baru.",
        },
    ),
    (
        "it",
        Words {
            signed_in_title: "{name} autorizzato",
            signed_in_line: "Puoi chiudere questa finestra e tornare a {app}.",
            moved_title: "Autorizzazione non conservata",
            moved_line: "L’indirizzo di {name} è cambiato durante l’autorizzazione. Avvia di nuovo l’autorizzazione in {app}.",
            failed_title: "Impossibile autorizzare {name}",
            failed_line: "Torna in {app} e riprova.",
            other_title: "Non è l’autorizzazione che {app} sta aspettando",
            other_line: "Questo risultato appartiene a un’altra autorizzazione. Avvia di nuovo l’autorizzazione in {app}.",
            ended_title: "Autorizzazione già terminata",
            ended_line: "Questa autorizzazione è già terminata. Torna in {app} per avviarne una nuova.",
        },
    ),
    (
        "ja",
        Words {
            signed_in_title: "{name} を認証しました",
            signed_in_line: "この{window}を閉じて、{app} に戻ってください。",
            moved_title: "認証を保存しませんでした",
            moved_line: "認証中に {name} のアドレスが変わりました。{app} でもう一度認証してください。",
            failed_title: "{name} を認証できませんでした",
            failed_line: "{app} に戻って、もう一度お試しください。",
            other_title: "{app} が待っている認証ではありません",
            other_line: "この結果は別の認証のものです。{app} でもう一度認証してください。",
            ended_title: "認証はすでに終了しています",
            ended_line: "この認証はすでに終了しています。{app} に戻って、新しく認証してください。",
        },
    ),
    (
        "ko",
        Words {
            signed_in_title: "{name}을(를) 인증했습니다",
            signed_in_line: "이 {windowAcc} 닫고 {app}에서 계속해 주세요.",
            moved_title: "인증이 저장되지 않았습니다",
            moved_line: "인증하는 동안 {name}의 주소가 바뀌었습니다. {app}에서 인증을 다시 시작해 주세요.",
            failed_title: "{name}을(를) 인증하지 못했습니다",
            failed_line: "{app}에서 다시 시도해 주세요.",
            other_title: "{app}에서 기다리던 인증이 아닙니다",
            other_line: "이 결과는 다른 인증의 것입니다. {app}에서 인증을 다시 시작해 주세요.",
            ended_title: "인증이 이미 끝났습니다",
            ended_line: "이 인증은 이미 끝났습니다. {app}에서 새로 시작해 주세요.",
        },
    ),
    (
        "pt",
        Words {
            signed_in_title: "{name} autorizado",
            signed_in_line: "Você pode fechar esta janela e voltar ao {app}.",
            moved_title: "Autorização não mantida",
            moved_line: "O endereço de {name} mudou durante a autorização. Inicie a autorização novamente no {app}.",
            failed_title: "Não foi possível autorizar {name}",
            failed_line: "Volte ao {app} para tentar de novo.",
            other_title: "Não é a autorização que o {app} está esperando",
            other_line: "Este resultado é de outra autorização. Inicie a autorização novamente no {app}.",
            ended_title: "Autorização já encerrada",
            ended_line: "Esta autorização já foi encerrada. Volte ao {app} para iniciar uma nova.",
        },
    ),
    (
        "ru",
        Words {
            signed_in_title: "{name} авторизован",
            signed_in_line: "Можно закрыть это окно и вернуться в {app}.",
            moved_title: "Авторизация не сохранена",
            moved_line: "Адрес {name} изменился во время авторизации. Начните авторизацию заново в {app}.",
            failed_title: "Не удалось авторизовать {name}",
            failed_line: "Вернитесь в {app} и повторите попытку.",
            other_title: "Это не та авторизация, которую ждёт {app}",
            other_line: "Этот результат относится к другой авторизации. Начните авторизацию заново в {app}.",
            ended_title: "Авторизация уже завершена",
            ended_line: "Эта авторизация уже завершена. Вернитесь в {app}, чтобы начать новую.",
        },
    ),
    (
        "th",
        Words {
            signed_in_title: "อนุญาต {name} แล้ว",
            signed_in_line: "ปิดหน้าต่างนี้แล้วกลับไปที่ {app} ได้เลย",
            moved_title: "ไม่ได้บันทึกการอนุญาต",
            moved_line: "ที่อยู่ของ {name} เปลี่ยนไประหว่างการอนุญาต ให้เริ่มการอนุญาตใหม่ใน {app}",
            failed_title: "อนุญาต {name} ไม่ได้",
            failed_line: "กลับไปที่ {app} แล้วลองอีกครั้ง",
            other_title: "ไม่ใช่การอนุญาตที่ {app} รออยู่",
            other_line: "ผลนี้เป็นของการอนุญาตอื่น ให้เริ่มการอนุญาตใหม่ใน {app}",
            ended_title: "การอนุญาตสิ้นสุดแล้ว",
            ended_line: "การอนุญาตนี้สิ้นสุดไปแล้ว กลับไปที่ {app} เพื่อเริ่มใหม่",
        },
    ),
    (
        "tr",
        Words {
            signed_in_title: "{name} yetkilendirildi",
            signed_in_line: "Bu pencereyi kapatıp {app} uygulamasına dönebilirsiniz.",
            moved_title: "Yetkilendirme kaydedilmedi",
            moved_line: "Yetkilendirme sırasında {name} adresi değişti. Yetkilendirmeyi {app} uygulamasında yeniden başlatın.",
            failed_title: "{name} yetkilendirilemedi",
            failed_line: "Yeniden denemek için {app} uygulamasına dönün.",
            other_title: "{app} uygulamasının beklediği yetkilendirme değil",
            other_line: "Bu sonuç başka bir yetkilendirmeye ait. Yetkilendirmeyi {app} uygulamasında yeniden başlatın.",
            ended_title: "Yetkilendirme zaten sona erdi",
            ended_line: "Bu yetkilendirme zaten sona erdi. Yenisini başlatmak için {app} uygulamasına dönün.",
        },
    ),
    (
        "vi",
        Words {
            signed_in_title: "Đã ủy quyền {name}",
            signed_in_line: "Bạn có thể đóng cửa sổ này và quay lại {app}.",
            moved_title: "Chưa lưu ủy quyền",
            moved_line: "Địa chỉ của {name} đã đổi trong lúc ủy quyền. Hãy ủy quyền lại trong {app}.",
            failed_title: "Không thể ủy quyền {name}",
            failed_line: "Hãy quay lại {app} để thử lại.",
            other_title: "Đây không phải lần ủy quyền {app} đang chờ",
            other_line: "Kết quả này thuộc về một lần ủy quyền khác. Hãy ủy quyền lại trong {app}.",
            ended_title: "Ủy quyền đã kết thúc",
            ended_line: "Lần ủy quyền này đã kết thúc. Hãy quay lại {app} để bắt đầu lần mới.",
        },
    ),
    (
        "zh-CN",
        Words {
            signed_in_title: "已授权 {name}",
            signed_in_line: "可以关闭此窗口，回到 {app}。",
            moved_title: "授权未保留",
            moved_line: "授权期间，{name} 的地址发生了变化。请回到 {app} 重新授权。",
            failed_title: "无法授权 {name}",
            failed_line: "请回到 {app} 重试。",
            other_title: "不是 {app} 正在等待的授权",
            other_line: "此结果属于另一次授权。请回到 {app} 重新授权。",
            ended_title: "授权已结束",
            ended_line: "此次授权已结束。请回到 {app} 重新开始。",
        },
    ),
    (
        "zh-TW",
        Words {
            signed_in_title: "已授權 {name}",
            signed_in_line: "你可以關閉此視窗，回到 {app}。",
            moved_title: "授權未保留",
            moved_line: "授權期間，{name} 的位址已變更。請回到 {app} 重新授權。",
            failed_title: "無法授權 {name}",
            failed_line: "請回到 {app} 再試一次。",
            other_title: "不是 {app} 正在等待的授權",
            other_line: "此結果屬於另一次授權。請回到 {app} 重新授權。",
            ended_title: "授權已結束",
            ended_line: "此次授權已結束。請回到 {app} 重新開始。",
        },
    ),
];

/// The page for a sign-in that came back with `outcome` for `name`, in the interface language
/// `language` (a tag; English where it is `None` or has no row). `detail` is the server's or the
/// system's own words for a failure, shown as a muted line and only for one.
pub(super) fn outcome_page(
    language: Option<&str>,
    outcome: Outcome,
    name: &str,
    detail: Option<&str>,
) -> Html<String> {
    let (tag, words) = language
        .and_then(|tag| WORDS.iter().find(|(known, _)| *known == tag))
        .map_or(("en", &ENGLISH), |(tag, words)| (*tag, words));
    let (kind, title, line) = match outcome {
        Outcome::SignedIn => (Kind::Success, words.signed_in_title, words.signed_in_line),
        Outcome::AddressMoved => (Kind::Warning, words.moved_title, words.moved_line),
        Outcome::Failed => (Kind::Error, words.failed_title, words.failed_line),
        Outcome::NotThisSignIn => (Kind::Warning, words.other_title, words.other_line),
        Outcome::AlreadyEnded => (Kind::Warning, words.ended_title, words.ended_line),
    };
    let detail = detail.filter(|_| outcome == Outcome::Failed);
    let text = Text {
        name,
        window: window_words(tag),
    };
    render_page(
        tag,
        kind,
        &text.html(title),
        &text.plain(title),
        &text.html(line),
        detail,
    )
}

/// The host system's word for a window in `tag`'s language, plain and as an object, for the
/// languages whose word differs by system (`appWindow` in `packages/ui/src/i18n/platformTerms.ts`):
/// macOS's, or the Windows one that Linux takes too. The page is served by the daemon's own host.
fn window_words(tag: &str) -> (&'static str, &'static str) {
    window_words_on(
        tag,
        crate::platform::HostOs::current() == crate::platform::HostOs::Macos,
    )
}

fn window_words_on(tag: &str, macos: bool) -> (&'static str, &'static str) {
    match (tag, macos) {
        ("ja", true) => ("ウインドウ", "ウインドウ"),
        ("ja", false) => ("ウィンドウ", "ウィンドウ"),
        ("ko", true) => ("윈도우", "윈도우를"),
        ("ko", false) => ("창", "창을"),
        _ => ("", ""),
    }
}

/// Fills a table text's placeholders.
struct Text<'a> {
    name: &'a str,
    window: (&'static str, &'static str),
}

impl Text<'_> {
    /// The text as HTML: the template and the name escaped, and the name isolated from the
    /// surrounding text's direction (`bdi`), so a name in another script cannot reorder the
    /// sentence around it.
    fn html(&self, template: &str) -> String {
        self.fill(
            template,
            &format!("<bdi dir=\"auto\">{}</bdi>", escape(self.name)),
        )
    }

    /// The text for the `<title>`, where there is no markup: the name wrapped in the first strong
    /// isolate and the pop of the isolate instead.
    fn plain(&self, template: &str) -> String {
        self.fill(template, &format!("\u{2068}{}\u{2069}", escape(self.name)))
    }

    /// The name goes in last, so a name that reads like a placeholder is left as it is.
    fn fill(&self, template: &str, name: &str) -> String {
        escape(template)
            .replace("{app}", &escape(crate::APP_NAME))
            .replace("{windowAcc}", self.window.1)
            .replace("{window}", self.window.0)
            .replace("{name}", name)
    }
}

#[derive(Clone, Copy)]
enum Kind {
    Success,
    Warning,
    Error,
}

impl Kind {
    fn class(self) -> &'static str {
        match self {
            Kind::Success => "success",
            Kind::Warning => "warning",
            Kind::Error => "error",
        }
    }

    /// The glyph drawn inside the coloured disc.
    fn glyph(self) -> &'static str {
        match self {
            Kind::Success => "<path d=\"M7.5 12.5l3 3 6-7\"/>",
            Kind::Warning => "<path d=\"M12 7.5v5.5M12 16.5v.01\"/>",
            Kind::Error => "<path d=\"M8.5 8.5l7 7M15.5 8.5l-7 7\"/>",
        }
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// Draws the page; `title`, `line` and `title_text` are already HTML-escaped, `detail` is not.
fn render_page(
    lang: &str,
    kind: Kind,
    title: &str,
    title_text: &str,
    line: &str,
    detail: Option<&str>,
) -> Html<String> {
    let dir = if crate::interface_language::is_right_to_left(lang) {
        "rtl"
    } else {
        "ltr"
    };
    let icon = base64::engine::general_purpose::STANDARD.encode(ICON);
    let detail = detail
        .map(|detail| format!("<p class=\"detail\" dir=\"auto\">{}</p>", escape(detail)))
        .unwrap_or_default();
    Html(format!(
        "<!DOCTYPE html><html lang=\"{lang}\" dir=\"{dir}\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
         <meta name=\"color-scheme\" content=\"light dark\"><title>{title_text}</title>\
         <style>{STYLE}</style></head><body><main>\
         <img class=\"icon\" src=\"data:image/png;base64,{icon}\" alt=\"\" width=\"56\" height=\"56\">\
         <svg class=\"glyph {class}\" viewBox=\"0 0 24 24\" width=\"36\" height=\"36\" aria-hidden=\"true\">\
         <circle cx=\"12\" cy=\"12\" r=\"11\"/>{glyph}</svg>\
         <h1>{title}</h1><p>{line}</p>{detail}</main></body></html>",
        class = kind.class(),
        glyph = kind.glyph(),
    ))
}

/// The page's styles, in the interface's own tokens, light and dark. From `styles/surfaces.css`,
/// whose values a test holds these to: the page `--panel` (light `#fafafa`, dark `#1e1f22`),
/// secondary text `--app-muted` in light, and the divider `--separator` (light and dark). From
/// HeroUI's theme, copied by hand and not pinned: text `--foreground` (`--eclipse` in light, `--snow`
/// in dark), secondary text in dark (`--muted`), and the status discs `--success`, `--warning` and
/// `--danger` (the dark theme redefines the last two), with each one's `--*-foreground` for the glyph.
const STYLE: &str = "\
:root{--bg:#fafafa;--fg:oklch(.2103 .0059 285.89);--muted:oklch(.5 .0138 285.94);\
--separator:oklch(.9 .004 286);\
--success:oklch(.7329 .1935 150.81);--on-success:oklch(.2103 .0059 285.89);\
--warning:oklch(.7819 .1585 72.33);--on-warning:oklch(.2103 .0059 285.89);\
--error:oklch(.6532 .2328 25.74);--on-error:oklch(.9911 0 0)}\
@media(prefers-color-scheme:dark){:root{--bg:#1e1f22;--fg:oklch(.9911 0 0);\
--muted:oklch(70.5% .015 286.067);--separator:oklch(.33 .006 286);\
--warning:oklch(.8203 .1388 76.34);--error:oklch(.594 .1967 24.63)}}\
*{box-sizing:border-box}\
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;\
background:var(--bg);color:var(--fg);\
font:15px/1.5 system-ui,-apple-system,'Segoe UI',Roboto,'Noto Sans',sans-serif}\
main{width:100%;max-width:400px;text-align:center}\
.icon{display:block;margin:0 auto 20px;border-radius:13px}\
.glyph{display:block;margin:0 auto 12px;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\
.glyph circle{stroke:none;fill:currentColor}.glyph path{fill:none}\
.success{color:var(--success);stroke:var(--on-success)}\
.warning{color:var(--warning);stroke:var(--on-warning)}\
.error{color:var(--error);stroke:var(--on-error)}\
h1{margin:0 0 8px;font-size:19px;line-height:1.35;font-weight:600;overflow-wrap:anywhere}\
p{margin:0;overflow-wrap:anywhere}\
.detail{margin-top:16px;padding-top:14px;border-top:1px solid var(--separator);\
font-size:13px;color:var(--muted)}";

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    const OUTCOMES: [Outcome; 5] = [
        Outcome::SignedIn,
        Outcome::AddressMoved,
        Outcome::Failed,
        Outcome::NotThisSignIn,
        Outcome::AlreadyEnded,
    ];

    fn html(language: Option<&str>, outcome: Outcome, name: &str, detail: Option<&str>) -> String {
        outcome_page(language, outcome, name, detail).0
    }

    fn fields(words: &Words) -> [&'static str; 10] {
        [
            words.signed_in_title,
            words.signed_in_line,
            words.moved_title,
            words.moved_line,
            words.failed_title,
            words.failed_line,
            words.other_title,
            words.other_line,
            words.ended_title,
            words.ended_line,
        ]
    }

    /// The `{...}` placeholders of `text`, without the host's window words, which only Japanese
    /// and Korean take.
    fn placeholders(text: &str) -> BTreeSet<&str> {
        text.split('{')
            .skip(1)
            .filter_map(|rest| rest.split('}').next())
            .filter(|token| !token.starts_with("window"))
            .collect()
    }

    #[test]
    fn every_language_the_interface_offers_has_words_with_the_english_placeholders() {
        let tags: BTreeSet<&str> = WORDS.iter().map(|(tag, _)| *tag).collect();
        assert_eq!(tags, crate::interface_language::tags().collect());
        let english = fields(&ENGLISH);
        for (tag, words) in WORDS {
            for (index, text) in fields(words).into_iter().enumerate() {
                assert!(!text.is_empty(), "{tag} {index}");
                assert_eq!(
                    placeholders(text),
                    placeholders(english[index]),
                    "{tag} {index}: {text}"
                );
            }
        }
    }

    #[test]
    fn only_japanese_and_korean_take_the_hosts_window_word() {
        for (tag, words) in WORDS {
            let used = fields(words)
                .iter()
                .filter(|text| text.contains("{window"))
                .count();
            assert_eq!(used, usize::from(matches!(*tag, "ja" | "ko")), "{tag}");
            assert_eq!(window_words(tag) != ("", ""), used == 1, "{tag}");
        }
        let (window, object) = window_words("ko");
        assert!(html(Some("ko"), Outcome::SignedIn, "S", None).contains(object));
        assert!(object.starts_with(window));
        assert!(html(Some("ja"), Outcome::SignedIn, "S", None).contains(window_words("ja").0));
    }

    /// The window words are copies of the UI's `appWindow` vocabulary.
    #[test]
    fn the_window_words_are_the_interfaces() {
        let source = include_str!("../../../../../../packages/ui/src/i18n/platformTerms.ts");
        assert_eq!(source.matches("appWindow: {").count(), 2);
        let (ja_mac, ja_win) = (
            window_words_on("ja", true).0,
            window_words_on("ja", false).0,
        );
        assert!(source.contains(&format!(
            "appWindow: {{ macos: \"{ja_mac}\", windows: \"{ja_win}\" }}"
        )));
        let (mac, win) = (window_words_on("ko", true), window_words_on("ko", false));
        assert!(source.contains(&format!(
            "appWindow: {{ macos: {{ base: \"{}\", acc: \"{}\"",
            mac.0, mac.1
        )));
        assert!(source.contains(&format!(
            "windows: {{ base: \"{}\", acc: \"{}\"",
            win.0, win.1
        )));
    }

    /// The page's surface, secondary text and divider are the interface's own values.
    #[test]
    fn the_colours_copied_from_the_interface_are_its_own() {
        let css = include_str!("../../../../../../packages/ui/src/styles/surfaces.css");
        for (declaration, in_page) in [
            ("--panel: #fafafa;", "--bg:#fafafa"),
            ("--panel: #1e1f22;", "--bg:#1e1f22"),
            (
                "--app-muted: oklch(0.5 0.0138 285.94);",
                "--muted:oklch(.5 .0138 285.94)",
            ),
            (
                "--separator: oklch(0.9 0.004 286);",
                "--separator:oklch(.9 .004 286)",
            ),
            (
                "--separator: oklch(0.33 0.006 286);",
                "--separator:oklch(.33 .006 286)",
            ),
        ] {
            assert!(css.contains(declaration), "{declaration}");
            assert!(STYLE.contains(in_page), "{in_page}");
        }
    }

    #[test]
    fn no_placeholder_is_left_in_any_page() {
        for (tag, _) in WORDS {
            for outcome in OUTCOMES {
                let page = html(Some(tag), outcome, "S", None);
                let body = page.split("</style>").nth(1).expect("body");
                assert!(
                    !body.contains('{') && !body.contains('}'),
                    "{tag} {outcome:?}"
                );
            }
        }
    }

    #[test]
    fn the_page_is_in_the_chosen_language() {
        let page = html(Some("zh-CN"), Outcome::SignedIn, "Linear", None);
        assert!(page.contains("lang=\"zh-CN\" dir=\"ltr\""));
        let (_, words) = WORDS.iter().find(|(tag, _)| *tag == "zh-CN").unwrap();
        let text = Text {
            name: "Linear",
            window: window_words("zh-CN"),
        };
        assert!(page.contains(&text.html(words.signed_in_title)));
        assert!(page.contains(&text.html(words.signed_in_line)));
    }

    #[test]
    fn english_is_the_fallback() {
        for language in [None, Some("xx"), Some("zh"), Some("en-GB"), Some("")] {
            let page = html(language, Outcome::SignedIn, "Linear", None);
            assert!(page.contains("lang=\"en\" dir=\"ltr\""), "{language:?}");
            assert_eq!(page, html(Some("en"), Outcome::SignedIn, "Linear", None));
        }
    }

    #[test]
    fn the_direction_follows_the_language() {
        for (tag, _) in WORDS {
            let direction = if *tag == "ar" { "rtl" } else { "ltr" };
            assert!(
                html(Some(tag), Outcome::Failed, "x", None)
                    .contains(&format!("lang=\"{tag}\" dir=\"{direction}\"")),
                "{tag}"
            );
        }
    }

    #[test]
    fn each_outcome_has_its_own_glyph() {
        let classes = [
            "glyph success",
            "glyph warning",
            "glyph error",
            "glyph warning",
            "glyph warning",
        ];
        for (outcome, class) in OUTCOMES.into_iter().zip(classes) {
            let page = html(None, outcome, "Linear", None);
            assert!(page.contains(&format!("class=\"{class}\"")), "{outcome:?}");
        }
    }

    #[test]
    fn a_name_is_isolated_in_the_text_and_the_title() {
        let page = html(None, Outcome::SignedIn, "Linear", None);
        let title = page
            .split_once("<title>")
            .unwrap()
            .1
            .split_once("</title>")
            .unwrap()
            .0;
        assert!(title.contains("\u{2068}Linear\u{2069}"));
        assert!(page.contains("<bdi dir=\"auto\">Linear</bdi>"));
        assert!(page.contains(crate::APP_NAME));
        let moved = html(None, Outcome::AddressMoved, "Linear", None);
        assert!(moved.contains("<bdi dir=\"auto\">Linear</bdi>"));
    }

    #[test]
    fn a_name_and_a_detail_are_escaped() {
        let page = html(
            None,
            Outcome::Failed,
            "<b>\"x\"</b> & co",
            Some("<script>alert(1)</script> & \"more\""),
        );
        assert!(!page.contains("<b>") && !page.contains("<script>"));
        assert!(page.contains("&lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; co"));
        assert!(page.contains("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;more&quot;"));
    }

    #[test]
    fn a_name_that_reads_like_a_placeholder_is_left_as_it_is() {
        let page = html(None, Outcome::AddressMoved, "{app}", None);
        assert!(page.contains("<bdi dir=\"auto\">{app}</bdi>"));
    }

    #[test]
    fn only_a_failure_shows_a_detail() {
        let detail = Some("invalid_grant");
        assert!(html(None, Outcome::Failed, "S", detail)
            .contains("<p class=\"detail\" dir=\"auto\">invalid_grant</p>"));
        assert!(!html(None, Outcome::Failed, "S", None).contains("class=\"detail\""));
        for outcome in OUTCOMES.into_iter().filter(|o| *o != Outcome::Failed) {
            assert!(!html(None, outcome, "S", detail).contains("invalid_grant"));
        }
    }

    #[test]
    fn the_page_is_self_contained() {
        let page = html(None, Outcome::SignedIn, "S", None);
        assert!(page.contains("src=\"data:image/png;base64,"));
        assert!(
            !page.contains("<script") && !page.contains("http://") && !page.contains("https://")
        );
    }
}
