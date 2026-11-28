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
alert level.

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
size to its size at the cap), and check the view at the largest accessibility size.
