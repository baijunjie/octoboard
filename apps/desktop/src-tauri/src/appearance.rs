//! A window's own appearance, and the one the menu bar icon's menu is drawn in. On macOS the two are
//! told apart: a window is pinned to light or dark through its own `NSWindow.appearance`
//! (`set_window_theme`), which the web view inside it follows for `prefers-color-scheme` and which no
//! other window or menu sees, while the menu, which belongs to no window, follows the system's
//! appearance. `menu_appearance` and `MENU_APPEARANCE_EVENT` (when it changes) tell the UI which
//! the menu uses: the system's on macOS, and elsewhere the local window's own, which the
//! notification-area flyout is themed from.
//!
//! The window API of tao would not do for the first: on macOS `Window::set_theme` sets the
//! application's `NSAppearance` (`NSApp setAppearance:`), so the last window to push its theme would
//! restyle every window and the menus too.

use serde::Deserialize;
use tauri::{AppHandle, WebviewWindow, Window, WindowEvent};

/// The event that carries the menu's appearance (`"light"` or `"dark"`) to every window each time it
/// changes.
const MENU_APPEARANCE_EVENT: &str = "menu-appearance-changed";

/// A theme a window is pinned to; no theme is the window following the system.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Light,
    Dark,
}

/// Pins the asking window's appearance to `theme`, or hands it back to the system with none, leaving
/// every other window as it is.
#[tauri::command]
pub fn set_window_theme(window: WebviewWindow, theme: Option<Theme>) -> Result<(), String> {
    platform::set_window_theme(&window, theme)
}

/// The appearance the menu bar icon's menu is drawn in (`"light"` or `"dark"`), whatever the windows
/// are pinned to, or `null` where the shell cannot tell. Changes follow as `MENU_APPEARANCE_EVENT`.
#[tauri::command]
pub fn menu_appearance(app: AppHandle) -> Option<&'static str> {
    platform::menu_appearance(&app).map(Theme::name)
}

impl Theme {
    fn name(self) -> &'static str {
        match self {
            Theme::Light => "light",
            Theme::Dark => "dark",
        }
    }
}

/// Starts following the system's appearance where the menu follows it, announcing each change as
/// `MENU_APPEARANCE_EVENT`. Called once, from `setup`, on the main thread.
pub fn install(app: &AppHandle) {
    platform::install(app);
}

/// Hears a window's theme change, which off macOS is the local window's, the one the menu follows,
/// and announces it.
pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if let WindowEvent::ThemeChanged(_) = event {
        platform::theme_changed(window);
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
        NSApplication, NSWindow,
    };
    use objc2_foundation::{
        NSArray, NSDistributedNotificationCenter, NSNotification, NSOperationQueue, NSString,
    };
    use tauri::{AppHandle, Emitter, WebviewWindow, Window};

    use super::{Theme, MENU_APPEARANCE_EVENT};

    /// What the system posts when the user (or the schedule of Auto) switches between light and dark.
    const THEME_CHANGED: &str = "AppleInterfaceThemeChangedNotification";

    pub fn set_window_theme(window: &WebviewWindow, theme: Option<Theme>) -> Result<(), String> {
        let ns_window = window.ns_window().map_err(|err| err.to_string())? as usize;
        window
            .run_on_main_thread(move || {
                // SAFETY: the address is of this window's `NSWindow`, which the window being
                // asked outlives (a closed window's command is not delivered), used on the main
                // thread, where AppKit objects are.
                let ns_window = unsafe { &*(ns_window as *const NSWindow) };
                // SAFETY: the two names are AppKit's own constants.
                let appearance = theme.and_then(|theme| {
                    NSAppearance::appearanceNamed(unsafe {
                        match theme {
                            Theme::Light => NSAppearanceNameAqua,
                            Theme::Dark => NSAppearanceNameDarkAqua,
                        }
                    })
                });
                // Nil hands the window back to the application's appearance, which this shell
                // never sets, so it is the system's.
                ns_window.setAppearance(appearance.as_deref());
            })
            .map_err(|err| err.to_string())
    }

    /// Read from the application's effective appearance, which follows the system's because nothing
    /// sets the application's own (`set_window_theme` pins one window only). AppKit is asked on the
    /// main thread, to which a caller elsewhere hands over and waits.
    pub fn menu_appearance(app: &AppHandle) -> Option<Theme> {
        if MainThreadMarker::new().is_some() {
            return read_appearance();
        }
        let (send, receive) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(read_appearance());
        })
        .ok()?;
        receive.recv().ok().flatten()
    }

    fn read_appearance() -> Option<Theme> {
        let mtm = MainThreadMarker::new()?;
        let app = NSApplication::sharedApplication(mtm);
        // SAFETY: the names are AppKit's own constants.
        let names =
            unsafe { NSArray::from_slice(&[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]) };
        let best = app
            .effectiveAppearance()
            .bestMatchFromAppearancesWithNames(&names)?;
        // SAFETY: as above.
        Some(if *best == *unsafe { NSAppearanceNameDarkAqua } {
            Theme::Dark
        } else {
            Theme::Light
        })
    }

    /// The system's appearance is announced by `install`'s observer, not by a window.
    pub fn theme_changed(_window: &Window) {}

    pub fn install(app: &AppHandle) {
        let app = app.clone();
        let changed = block2::RcBlock::new(move |_: std::ptr::NonNull<NSNotification>| {
            // Read in a block on the main queue rather than here: the application's effective
            // appearance may not have caught up when the announcement is delivered.
            let app = app.clone();
            let announce = block2::RcBlock::new(move || {
                if let Some(theme) = read_appearance() {
                    let _ = app.emit(MENU_APPEARANCE_EVENT, theme.name());
                }
            });
            // SAFETY: the main queue runs the block on the main thread.
            unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&announce) };
        });
        // SAFETY: the block is `'static`, no queue is given so it runs on the thread that posts
        // (the main one, for a distributed notification), and the center keeps the observer and
        // the block alive for the life of the process.
        unsafe {
            NSDistributedNotificationCenter::defaultCenter()
                .addObserverForName_object_queue_usingBlock(
                    Some(&NSString::from_str(THEME_CHANGED)),
                    None,
                    None,
                    &changed,
                );
        }
    }
}
#[cfg(target_os = "macos")]
use macos as platform;

/// Every target but macOS, Linux included.
#[cfg(not(target_os = "macos"))]
mod windows {
    use tauri::{AppHandle, Emitter, Manager, WebviewWindow, Window};

    use super::{Theme, MENU_APPEARANCE_EVENT};
    use crate::MAIN_WINDOW_LABEL;

    /// Tauri's own: on Windows the window's title bar (DWM) and its WebView2 take the theme, each
    /// per window; on Linux GTK's `gtk-application-prefer-dark-theme` is the application's, so a
    /// pinned window there restyles its siblings (and with none, the window follows that setting).
    /// The local window's choice is announced, as it is what the menu follows. On Windows tao also sends
    /// `ThemeChanged` as the theme is set, so the announcement is made twice there, which the UI takes
    /// as one (the same appearance); on Linux tao's `ThemeChanged` carries a dummy window id and so never
    /// reaches `on_window_event`, which makes this the only announcement. A change of the system's theme
    /// while the local window follows it is therefore announced on Windows only (unverified on Linux).
    pub fn set_window_theme(window: &WebviewWindow, theme: Option<Theme>) -> Result<(), String> {
        window
            .set_theme(theme.map(|theme| match theme {
                Theme::Light => tauri::Theme::Light,
                Theme::Dark => tauri::Theme::Dark,
            }))
            .map_err(|err| err.to_string())?;
        if window.label() == MAIN_WINDOW_LABEL {
            announce(
                window.app_handle(),
                theme.or_else(|| menu_appearance(window.app_handle())),
            );
        }
        Ok(())
    }

    /// The local window's theme as it is now (pinned, or the system's), which the notification-area
    /// flyout is themed from: its page takes the local window's choice, and no other window's.
    pub fn menu_appearance(app: &AppHandle) -> Option<Theme> {
        let theme = app.get_webview_window(MAIN_WINDOW_LABEL)?.theme().ok()?;
        Some(match theme {
            tauri::Theme::Dark => Theme::Dark,
            _ => Theme::Light,
        })
    }

    /// Announces the local window's theme when it is that window's.
    pub fn theme_changed(window: &Window) {
        if window.label() != MAIN_WINDOW_LABEL {
            return;
        }
        announce(window.app_handle(), menu_appearance(window.app_handle()));
    }

    fn announce(app: &AppHandle, theme: Option<Theme>) {
        if let Some(theme) = theme {
            let _ = app.emit(MENU_APPEARANCE_EVENT, theme.name());
        }
    }

    pub fn install(_app: &AppHandle) {}
}
#[cfg(not(target_os = "macos"))]
use windows as platform;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_theme_is_read_from_its_lowercase_name() {
        assert_eq!(
            serde_json::from_str::<Theme>("\"light\"").unwrap(),
            Theme::Light
        );
        assert_eq!(
            serde_json::from_str::<Theme>("\"dark\"").unwrap(),
            Theme::Dark
        );
        assert!(serde_json::from_str::<Theme>("\"system\"").is_err());
    }

    #[test]
    fn no_theme_is_following_the_system() {
        assert_eq!(serde_json::from_str::<Option<Theme>>("null").unwrap(), None);
    }

    #[test]
    fn the_menu_appearance_is_named_as_the_ui_reads_it() {
        assert_eq!(Theme::Light.name(), "light");
        assert_eq!(Theme::Dark.name(), "dark");
    }
}
