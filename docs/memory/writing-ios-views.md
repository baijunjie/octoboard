# Writing iOS views

## Make a field that may hold focus read-only with `LockableText`, never `.disabled`

`.disabled` on a focused `TextField` takes its focus and drops the keyboard. Where a field must stop taking edits for a
while (a send in flight, say) and may hold focus, wrap it in `LockableText`
(`apps/ios/Packages/OctoboardKit/Sources/OctoboardFeatures/PlainTextInput.swift`) rather than hand-rolling a lock: one
that puts the source value back while locked also undoes what code writes to it meanwhile (following another client's
edit, a new prompt).

## Keep a view's identity stable where it holds focus or attaches in `onAppear`

Moving a view between the branches of an `if`/`else` or a `switch` (a row that becomes a stack at large sizes, a body
chosen by status) gives it a new identity: it loses its focus, the keyboard and its `onChange` state, and one that
subscribes or attaches in `onAppear`/`onDisappear` is torn down and built again, with no guarantee that the new
`onAppear` comes after the old `onDisappear`. Switch the arrangement with `AnyLayout` (or a modifier) over the same
children instead. Conversely, a view kept while what it shows moves to another stream (another session, another tab)
gets no `onAppear`/`onDisappear` at all: key it by the stream's id with `.id(...)`, and count viewers per stream rather
than holding a flag, since the next view may appear before the last one goes.

## Hang lifecycle modifiers on a container that is always there, never on a `Group`

Modifiers on a `Group` are applied to each of its children: an `onAppear`, `onChange` or announcement that must run once
runs once per child, and a `Group { if … }` with no child runs none, its current branch's `onChange` going with the
branch when it is removed. Put such modifiers on a container that is always present (a `ZStack`/`VStack`, the `Form`)
or on the parent.

## Keep hand-off state in a parent that outlives the view that leaves

An `onChange` on a view that is removed never sees the final value. Wherever focus (keyboard or VoiceOver) must move on
as a view goes, record and act on the hand-off in a parent that stays. When reading `AccessibilityFocusState`, nil
means VoiceOver focus is on any element not bound to it, not that the bound element went away: count a nil as focus
leaving with the view only when it comes as that view leaves.

## Hide from VoiceOver what a cover leaves unreachable

`allowsHitTesting(false)` and a view laid over with `.overlay` stop touches only: the content stays in VoiceOver's
order, so give it `.accessibilityHidden(true)` as well. An `.overlay` also does not cover the sheets and alerts
presented from under it: a screen that must cover everything (the app lock) goes in a `UIWindow` of its own above the
alert level. No window level is above the on-screen keyboard: that window must also become key, which sends the keyboard
away, and give the key status back to the window that had it as it goes.

## Keep a control VoiceOver must reach out of another control's label

A button inside a `Button`'s label, or inside a container that is one element (`accessibilityElement(children:
.ignore)`, or an `accessibilityLabel` set on the container), cannot be reached by VoiceOver. Put the inner control
beside the row's button rather than in its label, or give the row an `accessibilityAction` for what the inner control
does.

## Cap a `@ScaledMetric` by hand when the glyph it sizes is capped inside the view

`@ScaledMetric` reads Dynamic Type from the environment the view sits in, so a `.dynamicTypeSize(...)` cap applied in
the view's own body (on a glyph) does not stop it: at the larger sizes the frame or room it sizes keeps growing past the
capped glyph and the 44 pt target. Wherever a capped glyph is framed by a scaled metric, cap the metric with `min` at
the value it reaches at the glyph's cap (the 44 pt target side, or the base value scaled from the text style's default
size to its size at the cap).

## Keep an open menu from being replaced while sessions change

SwiftUI replaces the whole native menu under an open `Menu` when it takes the items for new ones, with equal items too:
the menu goes back to its top and drops the tap under way. On a screen that follows a device's sessions that is every
few seconds. Each of these does it on its own:

- The view that holds the menu is evaluated, which makes new closures and bindings for the items. Give the items to
  `SteadyMenuItems`, as `LabeledPicker` does. Take subviews apart (`Group(subviews:)`) outside the `Menu`: inside it,
  options with container values or an optional tag count as new each time. Make `SteadyMenuItems` the menu's content
  directly: inside an `if`/`else` there, the menu is replaced although the items are kept. Branch outside the `Menu` or
  inside the items.
- Any environment value above the menu changes, one the menu never reads included. A `Binding(get:set:)` or a closure
  counts as changed each time it is made, so put a `HeldBinding` there, made once. Never keep the `Binding` itself for
  this: read through the environment while a view is updated, it gives the value it was made with. Put a value that
  changes with the sessions in an `@Observable` reference (`SessionsTabIconSource`). Reading `\.self` in a view does not
  show such a change.
- `refreshable` is an environment value too, its closure. Over a menu, apply it in a `ViewModifier` that takes only
  the model (`RefreshedByPerson`).
- For a menu in a sheet, any `sheet`, `fullScreenCover`, `photosPicker` or `fileImporter` of the screen under it is
  declared again, even one that is not up. `toastSheet` declares its sheet again only while it is up. Declare the
  others, and a sheet that holds a menu itself, in a `ViewModifier` that takes only what does not change with the
  sessions, and read what does inside its content (`QuestionCover`, `PresentedSheets`, the attach control's `Pickers`).

`OpenMenuUITests` holds a menu open while the demo's sessions change (`-demoSessionTurns`); run a new menu through the
same steps.

## Check iPad glass and toolbar placement separately as a sheet dismisses

On a physical iPad, dismiss Account Usage over a session. Watch the sidebar capsule edges for a flash and the
session heading for sideways movement. A solid fill can isolate the flash, but check again with the glass visible.
On iPadOS 27.2.1, SwiftUI glass could still flash in a background inside a `GlassEffectContainer`. Keep one
`UIVisualEffectView` per affected capsule behind the SwiftUI controls. Create it in `makeUIView` with
`UIGlassEffect(style: .regular)`, capsule corners and `tintAdjustmentMode = .normal`, and leave the effect in place
during updates. For a heading that moves relative to its tools, lay both out in one `.principal` toolbar item.
