import type { FieldVariant } from "./Field";

/** The attributes whose change takes a toast off the screen or puts it back (`liveToast` reads them), for a mutation
 * observer's `attributeFilter`. */
export const toastStateAttributes = ["data-hidden", "data-exiting"] as const;

/** Selectors for the parts of the layer's components that code outside it has to find in the DOM: an element a focus
 * hand-off goes to, a region whose geometry is measured, a test fixture's target. Which attribute or class marks each
 * part is the library's business, so it is written here only, and a change of library changes it here. */
export const partSelector = {
  /** The root of an `Alert`. */
  alert: "[data-slot=alert-root]",
  /** The status mark of an `Alert` (`AlertIndicator`). */
  alertIndicator: "[data-slot=alert-indicator]",
  /** The part of an `Alert` that holds its title and description (`AlertContent`). */
  alertContent: "[data-slot=alert-content]",
  /** The title of an `Alert` (`AlertTitle`). */
  alertTitle: "[data-slot=alert-title]",
  /** The description of an `Alert` (`AlertDescription`). */
  alertDescription: "[data-slot=alert-description]",
  /** The part of a `BadgeAnchor` that holds the anchor and its badge. */
  badgeAnchor: "[data-slot=badge-anchor]",
  /** The layer's `Chip`. */
  chip: "[data-slot=chip]",
  /** The popover of a `Menu` (its `MenuPopover`), submenus' included. */
  menuPopover: "[data-slot=dropdown-popover]",
  /** The visible name of a menu or list item (a `Label` inside it). */
  itemLabel: "[data-slot=label]",
  /** The description of a menu item (a `Description` inside it). */
  itemDescription: "[data-slot=description]",
  /** The visible name of a field (its `Label`). */
  fieldLabel: "[data-slot=label]",
  /** The help text of a field (its `Description`). */
  fieldDescription: "[data-slot=description]",
  /** The validation message of a field or field group (`FieldError` or `GroupFieldError`). */
  fieldError: "[data-slot=field-error]",
  /** The layer's `TextField`. */
  textField: "[data-slot=textfield]",
  /** The layer's `SearchField`. */
  searchField: "[data-slot=search-field], .search-field",
  /** The part of a `NumberField` enclosing the input and its step buttons. */
  numberFieldGroup: "[data-slot=number-field-group]",
  /** The root of a time field or a date picker (`TimeField`, `DatePicker`): what holds its label, segments and note. */
  temporalField: "[data-slot=time-field], [data-slot=date-picker]",
  /** The group around the editable segments of a `TimeField` or `DatePickerInput`. */
  dateInputGroup: "[data-slot=date-input-group]",
  /** A segment of a temporal field that holds no value yet and shows its placeholder; `segmentSelector` is one by type. */
  blankSegment: "[role=spinbutton][data-placeholder=true]",
  /** The popover of a `DatePicker` with its calendar, while it is open. */
  calendarPopover: "[data-slot=date-picker-popover]",
  /** The root of a `Select`. */
  select: "[data-slot=select]",
  /** The button of a `Select` that opens its options (`SelectTrigger`). */
  selectTrigger: "[data-slot=select-trigger]",
  /** The clear button of a `Select` (`SelectClearButton`). */
  selectClearButton: "[data-slot=select-clear-button]",
  /** The default indicator of a `Select` inside its `SelectTrigger`. */
  selectIndicator: "[data-slot=select-default-indicator]",
  /** The popover of a `Select` (`SelectPopover`). */
  selectPopover: "[data-slot=select-popover]",
  /** The layer's `Spinner`. */
  spinner: "[data-slot=spinner]",
  /** A `Disclosure`, and its trigger. */
  disclosure: "[data-slot=disclosure]",
  disclosureTrigger: "[data-slot=disclosure-trigger]",
  /** The part of a `Disclosure` that expands (`DisclosureContent`). */
  disclosureContent: "[data-slot=disclosure-content]",
  /** The body inside a `Disclosure`'s content (`DisclosureBody`). */
  disclosureBody: "[data-slot=disclosure-body]",
  /** The part of a `ComboBox` that encloses its input and trigger. */
  comboBoxInputGroup: "[data-slot=combo-box-input-group]",
  /** The button of a `ComboBox` that opens its options. */
  comboBoxTrigger: "[data-slot=combo-box-trigger]",
  /** The layer's `EmptyState`. */
  emptyState: "[data-slot=empty-state]",
  /** The layer's `Meter`. */
  meter: "[data-slot=meter]",
  /** The fill of a `Meter`, inside its track. */
  meterFill: "[data-slot=meter-fill]",
  /** The layer's `ProgressCircle`. */
  progressCircle: "[data-slot=progress-circle]",
  /** The percentage a `ProgressBar` prints (`ProgressBarOutput`). */
  progressBarOutput: "[data-slot=progress-bar-output]",
  /** The key caps of a `Kbd`. */
  kbd: ".kbd",
  /** The layer's `Surface`. */
  surface: "[data-slot=surface]",
  /** The layer's `Tag`, including its read-only form. */
  tag: "[data-slot=tag]",
  /** The backdrop of a `Modal`, including an alert modal's backdrop. */
  dialogBackdrop: "[data-slot=modal-backdrop], [data-slot=alert-dialog-backdrop]",
  /** The body of a `Modal` or alert modal (`ModalBody`). */
  dialogBody: "[data-slot=modal-body], [data-slot=alert-dialog-body]",
  /** The heading of a `Modal` or alert modal (`ModalHeading`). */
  dialogHeading: "[data-slot=modal-heading], [data-slot=alert-dialog-heading]",
  /** The status icon of a `Modal` or alert modal (`ModalStatusIcon`). */
  dialogIcon: "[data-slot=modal-icon], [data-slot=alert-dialog-icon]",
  /** The close button of a dialog (`ModalCloseButton`). */
  dialogCloseButton: "[data-slot$=close-trigger]",
  /** The footer of a dialog or alert dialog (`ModalFooter`). */
  dialogFooter: "[data-slot=modal-footer], [data-slot=alert-dialog-footer]",
  /** The dialog surface inside a regular `Modal`. */
  modalDialog: "[data-slot=modal-dialog]",
  /** The header of an alert `Modal` (`ModalHeader`). */
  alertDialogHeader: "[data-slot=alert-dialog-header]",
  /** A control the library marks disabled without a native `disabled` (a menu item, a list option). */
  disabledControl: '[data-disabled="true"]',
  /** A `Button` that is `pending`. */
  pendingButton: "[data-pending=true]",
  /** What wraps the trigger of a mark `Tooltip` (`trigger="mark"`); not the `phrasing` form, whose span is not marked. */
  tooltipTrigger: "[data-slot=tooltip-trigger]",
  /** What is drawn with a tooltip's surface: a `Tooltip`'s popover, or the popover a tap opens in place of one. */
  tooltipSurface: ".tooltip",
  /** The visible box of a `Switch` (its track) or a `Checkbox`, which the hidden input behind it is not. */
  toggleBox: ".switch__control, .checkbox__control",
  /** The box of a radio or a checkbox option (`Radio`, `Checkbox`), which carries the disabled state. */
  optionControl: "[data-slot=radio], [data-slot=checkbox]",
  /** The region the toasts are stacked in (`ToastRegion`), and one toast in it. */
  toastRegion: "[data-slot=toast-region]",
  toast: "[data-slot=toast]",
  /** A toast that is on screen, not one fading out or hidden behind the stack's limit. */
  liveToast: `[data-slot=toast]${toastStateAttributes.map((name) => `:not([${name}="true"])`).join("")}`,
  /** A tooltip that is open, not one fading out. */
  liveTooltip: "[role=tooltip]:not([data-exiting])",
  /** The title of a `Toast` (`ToastTitle`). */
  toastTitle: "[data-slot=toast-title]",
  /** The description of a `Toast` (`ToastDescription`). */
  toastDescription: "[data-slot=toast-description]",
  /** A toast's text: its title and description, which can be selected. */
  toastText: "[data-slot=toast-title], [data-slot=toast-description]",
  /** The scroller of a `TabListContainer`, and the container around it. */
  tabScroller: ".tabs__list-container__scroller",
  tabListContainer: ".tabs__list-container",
  /** The indicator of the selected `Tab`. */
  tabIndicator: "[data-slot=tabs-indicator]",
  /** The layer's `TabPanel`. */
  tabPanel: "[data-slot=tabs-panel]",
  /** A `ScrollShadow`, or an element drawn as one with `useScrollShadow`. */
  scrollShadow: ".scroll-shadow",
} as const;

/** The segment of a temporal field that holds `type` (`hour`, `minute`, `dayPeriod`, `year`...), or any segment with
 * no `type`. */
export const segmentSelector = (type?: string): string => (type === undefined ? "[role=spinbutton][data-type]" : `[role=spinbutton][data-type=${type}]`);

const FIELD_VARIANT_CLASS = {
  input: "input",
  textarea: "textarea",
  select: "select",
  searchField: "search-field",
  inputGroup: "input-group",
  numberField: "number-field",
  dateInputGroup: "date-input-group",
  checkbox: "checkbox",
  radioGroup: "radio-group",
} as const;

/** The class HeroUI puts on a field control drawn in `variant` (`primary` on a pane's own background, `secondary` on a
 * surface), for `control` or, with none, on any of the field controls the layer draws. A combo box has no class of its
 * own for it (HeroUI 3.2.6): its `Input` carries `input--<variant>`. */
export const fieldVariantSelector = (variant: FieldVariant, control?: keyof typeof FIELD_VARIANT_CLASS): string =>
  (control === undefined ? Object.values(FIELD_VARIANT_CLASS) : [FIELD_VARIANT_CLASS[control]]).map((name) => `.${name}--${variant}`).join(", ");
