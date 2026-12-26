#if DEBUG
  import Foundation
  import OctoboardClient
  import OctoboardProtocol

  /// The release report includes two historical snapshots of a form, before and after submission.
  enum DemoReport {
    private typealias F = ProtocolFixtures
    private static let session = "s-coord"

    static func answer(_ request: ControlInput.Request, on connection: ScriptedConnection) -> Bool {
      switch request.body {
      case .listPages(let list) where list.session == session:
        connection.deliver(
          F.frame([
            "type": "page_list", "id": request.id.map { $0 as any Sendable } ?? NSNull(), "session_id": session,
            "pages": pages,
          ]))
        return true
      case .submitPage(let submit):
        let known = pages.contains { $0["id"] as? String == submit.page }
        connection.deliver(
          F.error(
            id: request.id, code: known ? "page_not_current" : "unknown_page",
            message: known ? "Report pages are read-only." : "Unknown page.",
            params: known ? [:] : ["page": submit.page]))
        return true
      default:
        return false
      }
    }

    private static let created = 1_763_600_000_000 - 3 * 60 * 60_000

    private static var pages: [F.Fields] {
      if let report = StoreDemo.report {
        let completed = Calendar.current.date(bySettingHour: 9, minute: 30, second: 0, of: Date()) ?? Date()
        return [page("pg-store", Int(completed.timeIntervalSince1970 * 1000), report)]
      }
      if UserDefaults.standard.bool(forKey: "demoEmptyReport") { return [] }
      if UserDefaults.standard.bool(forKey: "demoReportImages") {
        return [page("pg-images", created, DemoAcceptance.imagePage)]
      }
      if UserDefaults.standard.bool(forKey: "demoReportLinks") {
        return [page("pg-links", created, DemoAcceptance.linksPage)]
      }
      return [
        page("pg-1", created, summary),
        page("pg-2", created + 45 * 60_000, charts),
        page("pg-3", created + 100 * 60_000, form),
        page(
          "pg-4", created + 110 * 60_000, form,
          submission: [
            "name": "Alex", "ticket": "OCTO-123", "count": 4, "mode": "careful", "area": "ui",
            "topics": ["swift"], "notify": true, "email": "alex@example.com", "effort": 8, "decision": "approve",
          ]),
        page("pg-5", created + 120 * 60_000, result),
      ]
    }

    private static func page(
      _ id: String, _ at: Int, _ content: F.Fields, submission: F.Fields? = nil
    ) -> F.Fields {
      [
        "id": id, "session_id": session, "content": content, "created_at": at,
        "submission": submission.map { $0 as any Sendable } ?? NSNull(),
        "submission_revision": submission == nil ? 0 : 1,
      ]
    }

    private static let result: F.Fields = [
      "title": "Release results",
      "body": [
        [
          "type": "callout", "tone": "success", "title": "Ready for release",
          "text": "Both failed checks passed on the second run.",
        ] as F.Fields,
        ["type": "stat", "label": "Tests passed", "value": 414] as F.Fields,
        ["type": "markdown", "text": "The release candidate is ready for **staging**."] as F.Fields,
      ] as [F.Fields],
    ]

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
                "Run `pnpm verify` again; the **UI** suite needs a *second* look.\n\n- a list item\n- [a link](https://example.com)\n- [the preview](http://localhost:5173)",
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
                ["key": "Branch", "value": "main"] as F.Fields, ["key": "Commit", "value": "`0023f78`"] as F.Fields,
                [
                  "key": "Changes",
                  "value":
                    "**Since Monday:**\n- the export, with a line long enough to wrap in the panel\n- fewer *retries*\n\nSee [the notes](https://example.com/notes).",
                ] as F.Fields,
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
                    [
                      "/api/sessions", 1204, true,
                      "[Paged reads](https://example.com/paging) keep the reply small enough to stream.",
                    ],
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
        [
          "type": "chart",
          "option": [
            "title": ["text": "Files by folder"] as F.Fields,
            "xAxis": ["type": "value"] as F.Fields,
            "yAxis": ["type": "category", "data": ["apps", "docs"]] as F.Fields,
            "series": [
              ["type": "bar", "name": "files", "data": [812, 240]] as F.Fields,
              ["type": "bar", "name": "tests", "data": [300, 90]] as F.Fields,
            ] as [F.Fields],
          ] as F.Fields,
        ] as F.Fields,
      ] as [F.Fields],
    ]

    private static let form: F.Fields = [
      "title": "Release review",
      "body": [
        ["type": "markdown", "text": "Archived review form."] as F.Fields,
        [
          "type": "text", "name": "name", "label": "Your name", "required": true, "default": "Sam",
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
        ["type": "submit", "label": "Submit review", "name": "action", "value": "send"] as F.Fields,
        [
          "type": "choices", "name": "decision", "label": "Decision",
          "options": [
            ["value": "approve", "label": "Approve"] as F.Fields, ["value": "reject", "label": "Reject"] as F.Fields,
          ] as [F.Fields],
        ] as F.Fields,
      ] as [F.Fields],
    ]
  }
#endif
