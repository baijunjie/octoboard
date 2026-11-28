#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The demo daemon's answers for the Report panel: the console session `s-coord` has three pages that together use
  /// every kind of component, the newest with a form. Submitting it marks it submitted (and says so in a
  /// `page_submission`), so a second submission is refused, as the daemon refuses it.
  enum DemoReport {
    private typealias F = ProtocolFixtures

    /// The pages' state: whether the newest one was submitted, and with what.
    private final class State: @unchecked Sendable {
      private let lock = NSLock()
      private var submission: F.Fields?
      private var revision = 0

      func submit(_ data: F.Fields) -> Int? {
        lock.lock()
        defer { lock.unlock() }
        guard submission == nil else { return nil }
        submission = data
        revision += 1
        return revision
      }

      var current: (submission: F.Fields?, revision: Int) {
        lock.lock()
        defer { lock.unlock() }
        return (submission, revision)
      }
    }

    private static let state = State()
    private static let session = "s-coord"
    private static let formPage = "pg-3"

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .listPages(let list) where list.session == session:
        let (submission, revision) = state.current
        connection.deliver(
          F.frame([
            "type": "page_list", "id": request.id.map { $0 as any Sendable } ?? NSNull(), "session_id": session,
            "pages": pages(submission: submission, revision: revision),
          ]))
        return true
      case .submitPage(let submit) where submit.page == formPage:
        guard let data = try? JSONEncoder().encode(submit.data),
          let object = try? JSONSerialization.jsonObject(with: data) as? F.Fields
        else { return false }
        if let revision = state.submit(object) {
          connection.deliver(
            F.frame([
              "type": "page_submission", "session_id": session, "page": formPage, "submission": object,
              "submission_revision": revision,
            ]))
          connection.deliver(F.ack(id: request.id))
        } else {
          connection.deliver(
            F.error(
              id: request.id, code: "page_already_submitted", message: "This page was already submitted."))
        }
        return true
      default:
        return false
      }
    }

    private static let created = 1_763_600_000_000 - 3 * 60 * 60_000

    private static func pages(submission: F.Fields?, revision: Int) -> [F.Fields] {
      [
        page("pg-1", created, summary, nil, 0),
        page("pg-2", created + 45 * 60_000, charts, nil, 0),
        page("pg-3", created + 100 * 60_000, form, submission, revision),
      ]
    }

    private static func page(
      _ id: String, _ at: Int, _ content: F.Fields, _ submission: F.Fields?, _ revision: Int
    ) -> F.Fields {
      [
        "id": id, "session_id": session, "content": content, "created_at": at,
        "submission": submission.map { $0 as any Sendable } ?? NSNull(), "submission_revision": revision,
      ]
    }

    private static let summary: F.Fields = [
      "title": "Release check",
      "body": [
        [
          "type": "callout", "tone": "warning", "title": "Two checks failed",
          "text": "The **main** branch is not ready: see below.",
        ] as F.Fields,
        [
          "type": "columns",
          "children": [
            [
              "type": "stat", "label": "Tests passed", "value": 412, "change": "+12", "trend": "up",
              "sentiment": "positive",
            ] as F.Fields,
            [
              "type": "stat", "label": "Build time", "value": "3m 20s", "change": "-8%", "trend": "down",
              "sentiment": "positive",
            ] as F.Fields,
            ["type": "stat", "label": "Flaky", "value": 3, "change": "same", "trend": "flat"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
        [
          "type": "section", "heading": "Details",
          "children": [
            [
              "type": "markdown",
              "text":
                "Run `pnpm verify` again; the **UI** suite needs a *second* look.\n\n- a list item\n- [a link](https://example.com)",
            ] as F.Fields,
            [
              // An image attached when the page was pushed, embedded as a reference definition, and the same image as
              // a link, which keeps its link beside the control that opens the image.
              "type": "markdown",
              "text": "![Build screenshot][shot] [![Linked screenshot][shot]](https://example.com/build)\n\n"
                + "[shot]: data:image/png;base64,\(DemoRepo.png(width: 120, height: 72).base64EncodedString())",
            ] as F.Fields,
            [
              "type": "key_values",
              "items": [
                ["key": "Branch", "value": "main"] as F.Fields, ["key": "Commit", "value": "0023f78"] as F.Fields,
                ["key": "Clean", "value": false] as F.Fields, ["key": "Duration", "value": 200.5] as F.Fields,
              ] as [F.Fields],
            ] as F.Fields,
            ["type": "divider", "label": "Evidence"] as F.Fields,
            [
              "type": "code", "label": "ReportPanel.swift", "language": "swift",
              "code": "struct ReportPanel: View {\n  var body: some View {\n    Text(\"Report\")\n  }\n}\n",
            ] as F.Fields,
            [
              "type": "diff", "label": "The fix",
              "diff":
                "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+three\n four\n",
            ] as F.Fields,
            ["type": "copyable", "label": "Command", "text": "pnpm verify --quick"] as F.Fields,
            [
              "type": "copyable", "label": "Note", "monospace": false,
              "text": "Plain prose that the person may want to paste somewhere else, and that wraps.",
            ] as F.Fields,
            ["type": "hologram", "depth": 3] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
      ] as [F.Fields],
    ]

    private static let charts: F.Fields = [
      "title": "Performance",
      "body": [
        [
          "type": "chart", "summary": "Requests per day, 14 days, the last 7 shown first",
          "option": [
            "title": ["text": "Requests", "subtext": "per day, pinch or drag to move the window"] as F.Fields,
            "tooltip": ["trigger": "axis"] as F.Fields,
            "dataZoom": [["type": "inside", "start": 50, "end": 100] as F.Fields, ["type": "slider"] as F.Fields],
            "xAxis": [
              "type": "category",
              "data": [
                "1 Nov", "2 Nov", "3 Nov", "4 Nov", "5 Nov", "6 Nov", "7 Nov", "8 Nov", "9 Nov", "10 Nov", "11 Nov",
                "12 Nov", "13 Nov", "14 Nov",
              ],
            ] as F.Fields,
            "yAxis": ["type": "value"] as F.Fields,
            "series": [
              [
                "type": "line", "name": "Calls",
                "data": [1204, 980, 1320, 1410, 1100, 870, 910, 1250, 1480, 1630, 1590, 1210, 1340, 1720],
              ] as F.Fields,
              [
                "type": "bar", "name": "Errors", "data": [12, 9, 31, 22, 8, 5, 7, 18, 40, 27, 19, 11, 14, 36],
              ] as F.Fields,
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "tabs",
          "tabs": [
            [
              "label": "Latency",
              "children": [
                [
                  "type": "chart", "summary": "Latency by weekday",
                  "option": [
                    "title": ["text": "Latency", "subtext": "milliseconds"] as F.Fields, "legend": F.Fields(),
                    "tooltip": ["trigger": "axis"] as F.Fields,
                    "xAxis": ["type": "category", "data": ["Mon", "Tue", "Wed", "Thu", "Fri"]] as F.Fields,
                    "yAxis": ["type": "value", "name": "ms"] as F.Fields,
                    "series": [
                      ["type": "line", "name": "p50", "smooth": true, "data": [120, 132, 101, 134, 90]] as F.Fields,
                      ["type": "bar", "name": "p99", "data": [220, 182, 191, 234, 290]] as F.Fields,
                    ] as [F.Fields],
                  ] as F.Fields,
                ] as F.Fields
              ] as [F.Fields],
            ] as F.Fields,
            [
              "label": "Table",
              "children": [
                [
                  "type": "table", "caption": "Slowest requests",
                  "columns": [
                    ["label": "Route"] as F.Fields, ["label": "Calls"] as F.Fields, ["label": "Cached"] as F.Fields,
                    ["label": "Note"] as F.Fields,
                  ],
                  "rows": [
                    ["/api/sessions", 1204, true, "Paged reads keep the reply small enough to stream."],
                    ["/api/files", 98, false, "Reads a whole file when no range is asked for."],
                    ["/api/changes", 9120, true, NSNull()],
                  ] as [[any Sendable]],
                ] as F.Fields
              ] as [F.Fields],
            ] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
        [
          "type": "chart",
          "option": [
            "title": ["text": "Traffic by source"] as F.Fields,
            "series": [
              [
                "type": "pie", "radius": ["40%", "70%"],
                "data": [
                  ["name": "Search", "value": 1048] as F.Fields, ["name": "Direct", "value": 735] as F.Fields,
                  ["name": "Email", "value": 580] as F.Fields,
                ] as [F.Fields],
              ] as F.Fields
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "chart", "height": 280,
          "option": [
            "title": ["text": "Skills"] as F.Fields,
            "radar": [
              "indicator": [
                ["name": "Speed", "max": 10] as F.Fields, ["name": "Safety", "max": 10] as F.Fields,
                ["name": "Clarity", "max": 10] as F.Fields, ["name": "Reach", "max": 10] as F.Fields,
                ["name": "Cost", "max": 10] as F.Fields,
              ] as [F.Fields]
            ] as F.Fields,
            "series": [
              ["type": "radar", "data": [["name": "Now", "value": [8, 6, 9, 5, 7]] as F.Fields] as [F.Fields]]
                as F.Fields
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "chart",
          "option": [
            "title": ["text": "Conversion"] as F.Fields,
            "series": [
              [
                "type": "funnel",
                "data": [
                  ["name": "Visit", "value": 100] as F.Fields, ["name": "Sign up", "value": 60] as F.Fields,
                  ["name": "Buy", "value": 20] as F.Fields,
                ] as [F.Fields],
              ] as F.Fields
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "chart",
          "option": [
            "title": ["text": "Activity"] as F.Fields,
            "xAxis": ["type": "category", "data": ["Mon", "Tue", "Wed"]] as F.Fields,
            "yAxis": ["type": "category", "data": ["Morning", "Evening"]] as F.Fields,
            "visualMap": ["min": 0, "max": 10] as F.Fields,
            "series": [
              ["type": "heatmap", "data": [[0, 0, 3], [1, 0, 7], [2, 0, 1], [0, 1, 9], [1, 1, 4], [2, 1, 6]]]
                as F.Fields
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "chart", "height": 220,
          "option": [
            "series": [
              ["type": "gauge", "max": 100, "data": [["name": "Disk", "value": 68] as F.Fields] as [F.Fields]]
                as F.Fields
            ] as [F.Fields]
          ] as F.Fields,
        ] as F.Fields,
        [
          "type": "chart",
          "option": [
            "title": ["text": "Size against time"] as F.Fields,
            "xAxis": ["type": "value", "name": "files"] as F.Fields,
            "yAxis": ["type": "value", "name": "seconds"] as F.Fields,
            "series": [
              ["type": "scatter", "name": "builds", "data": [[1, 2], [3, 5], [5, 4], [8, 9]]] as F.Fields
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
      ] as [F.Fields],
    ]

    private static let form: F.Fields = [
      "title": "What next?",
      "body": [
        ["type": "markdown", "text": "Choose how to continue, then send your answer."] as F.Fields,
        [
          "type": "text", "name": "name", "label": "Your name", "required": true, "placeholder": "Ada",
          "max_length": 20,
        ] as F.Fields,
        ["type": "text", "name": "ticket", "label": "Ticket", "description": "Like OCTO-123", "pattern": "OCTO-[0-9]+"]
          as F.Fields,
        ["type": "textarea", "name": "notes", "label": "Notes", "rows": 3] as F.Fields,
        ["type": "number", "name": "count", "label": "How many", "min": 0, "max": 10, "step": 2, "default": 2]
          as F.Fields,
        ["type": "date", "name": "due", "label": "Due date"] as F.Fields,
        ["type": "time", "name": "at", "label": "Time"] as F.Fields,
        [
          "type": "radio", "name": "mode", "label": "Mode", "required": true,
          "options": [
            ["value": "fast", "label": "Fast"] as F.Fields, ["value": "careful", "label": "Careful"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
        [
          "type": "select", "name": "area", "label": "Area",
          "options": [
            ["value": "ui"] as F.Fields, ["value": "daemon"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
        [
          "type": "checkboxes", "name": "topics", "label": "Topics", "min_selected": 1,
          "options": [
            ["value": "rust"] as F.Fields, ["value": "swift"] as F.Fields, ["value": "sqlite"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
        ["type": "toggle", "name": "notify", "label": "Tell me when it is done"] as F.Fields,
        [
          "type": "text", "name": "email", "label": "Email",
          "visible_when": ["field": "notify", "equals": true] as F.Fields,
        ] as F.Fields,
        ["type": "slider", "name": "effort", "label": "Effort", "min": 0, "max": 10, "step": 1, "default": 5]
          as F.Fields,
        ["type": "submit", "label": "Send", "name": "action", "value": "send"] as F.Fields,
        [
          "type": "choices", "name": "decision", "label": "Or decide right away",
          "options": [
            ["value": "approve", "label": "Approve"] as F.Fields, ["value": "reject", "label": "Reject"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
      ] as [F.Fields],
    ]
  }
#endif
