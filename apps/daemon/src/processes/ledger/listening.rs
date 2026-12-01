//! Which of an agent's background tasks run a service: one whose processes are all given over to
//! a process listening on a TCP port. The agent says what a task's command is and its provider
//! says what that command's processes carry in their command line
//! ([`crate::adapter::AgentProvider::task_process_marker`]); this finds them among the agent's
//! direct children and what descends from those, and reads their ports. A process of the task that
//! listens, waits on a listener (the shell, a script runner) or serves one (a helper it starts) is
//! the service's; any other process is work still going on beside it, such as the other steps of a
//! test run whose servers listen, and the task then runs no service. A task found running a
//! service is answered with the ports its listeners hold and the processes it is made of
//! ([`ServiceShape`]), for the caller to see whether they stay the same from one look to the next:
//! a test run whose servers stay open still starts and ends processes as it goes. Every launch
//! asked about is answered from one read of the table and one read of the processes' sockets.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::table::{self, Identity, Table};
use super::ProcessLedger;
use crate::platform::proc::ProcessId;

/// One launch's background tasks to look at: each task's id with the marker its processes carry.
pub type LaunchTasks = (String, Vec<(String, String)>);

/// A task's processes, each with its parent within the task's tree (`None` for a direct child of
/// the agent), a parent always listed before its children.
type TaskTree = Vec<(ProcessId, Option<ProcessId>)>;

/// What one look saw of a task running a service: the ports its listening processes hold, and
/// every process of the task by pid and start time, so a process that ended and one that started
/// in its place are told apart.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ServiceShape {
    pub ports: BTreeSet<u16>,
    pub processes: BTreeSet<(u32, u64)>,
}

/// The tasks of one launch found running a service, by task id, each with its [`ServiceShape`].
pub type ServiceTasks = HashMap<String, ServiceShape>;

impl ProcessLedger {
    /// For each of `launches`, its tasks that run a service now (see the module documentation)
    /// with their shapes, by launch id. A launch whose answer cannot be told (it is not followed or
    /// its agent is not running) is left out, as is every launch when the table cannot be read, so
    /// the caller leaves what it knew as it was. Reads the table and the processes' sockets:
    /// **blocks**.
    pub fn tasks_listening(&self, launches: &[LaunchTasks]) -> HashMap<String, ServiceTasks> {
        let agents: Vec<(Identity, &LaunchTasks)> = {
            let book = self.book();
            launches
                .iter()
                .filter_map(|launch| Some((book.launches.get(&launch.0)?.agent?, launch)))
                .collect()
        };
        if agents.is_empty() {
            return HashMap::new();
        }
        let Some(table) = self.read_table() else {
            return HashMap::new();
        };
        let agents: Vec<_> = agents
            .into_iter()
            .filter(|(agent, _)| table.has(agent))
            .collect();
        listening_in(
            &table,
            &agents,
            |id| table::argv(id).map(|argv| argv.join(" ")),
            table::listening_ports_by_pid,
        )
    }
}

/// [`ProcessLedger::tasks_listening`] over `table`, for launches whose `agents` run in it, with
/// the command line of a process and the listening ports of some processes given by
/// `command_line` and `ports`. A task's processes are the direct children of its launch's agent
/// whose command line holds its marker, and their descendants; it runs a service when some of them
/// listen and each of the others is an ancestor or a descendant of one that does.
fn listening_in(
    table: &Table,
    agents: &[(Identity, &LaunchTasks)],
    command_line: impl Fn(Identity) -> Option<String>,
    ports: impl Fn(&[ProcessId]) -> Vec<(ProcessId, u16)>,
) -> HashMap<String, ServiceTasks> {
    let mut children: HashMap<ProcessId, Vec<Identity>> = HashMap::new();
    for proc in table.procs() {
        if let Some(parent) = table.parent(proc) {
            children.entry(parent.id.pid).or_default().push(proc.id);
        }
    }
    let mut lines: HashMap<Identity, Option<String>> = HashMap::new();
    // Each task's processes, by launch and task, each with its parent within the task's tree
    // (`None` for a direct child of the agent).
    let mut processes: Vec<(&str, &str, TaskTree)> = Vec::new();
    for (agent, (launch, tasks)) in agents {
        let direct = children.get(&agent.pid).map(Vec::as_slice).unwrap_or(&[]);
        for (task, marker) in tasks {
            let mut found: TaskTree = Vec::new();
            for child in direct {
                let line = lines.entry(*child).or_insert_with(|| command_line(*child));
                if line
                    .as_deref()
                    .is_some_and(|line| line.contains(marker.as_str()))
                {
                    found.push((child.pid, None));
                }
            }
            // Each pid is walked once: a reused pid with an equal start time can close a cycle.
            let mut seen: HashSet<ProcessId> = found.iter().map(|(pid, _)| *pid).collect();
            let mut next = 0;
            while next < found.len() {
                let parent = found[next].0;
                if let Some(below) = children.get(&parent) {
                    for id in below {
                        if seen.insert(id.pid) {
                            found.push((id.pid, Some(parent)));
                        }
                    }
                }
                next += 1;
            }
            processes.push((launch, task, found));
        }
    }
    let every: HashSet<ProcessId> = processes
        .iter()
        .flat_map(|(_, _, found)| found.iter().map(|(pid, _)| *pid))
        .collect();
    let mut held: HashMap<ProcessId, BTreeSet<u16>> = HashMap::new();
    if !every.is_empty() {
        let every: Vec<ProcessId> = every.into_iter().collect();
        for (pid, port) in ports(&every) {
            held.entry(pid).or_default().insert(port);
        }
    }
    let listeners: HashSet<ProcessId> = held.keys().copied().collect();
    let mut listening: HashMap<String, ServiceTasks> = agents
        .iter()
        .map(|(_, (launch, _))| (launch.clone(), HashMap::new()))
        .collect();
    for (launch, task, found) in processes {
        if serves_only(&found, &listeners) {
            let shape = ServiceShape {
                ports: found
                    .iter()
                    .filter_map(|(pid, _)| held.get(pid))
                    .flatten()
                    .copied()
                    .collect(),
                processes: found
                    .iter()
                    .filter_map(|(pid, _)| table.get(*pid))
                    .map(|proc| (proc.id.pid.0, proc.id.start_micros))
                    .collect(),
            };
            listening
                .entry(launch.to_string())
                .or_default()
                .insert(task.to_string(), shape);
        }
    }
    listening
}

/// Whether a task's processes, `found` with each one's parent within the task's tree, run only a
/// service: some of them are among `listeners`, and every other one is an ancestor of a listener
/// (a shell or a script runner waiting on it) or a descendant of one (a helper it started).
fn serves_only(found: &[(ProcessId, Option<ProcessId>)], listeners: &HashSet<ProcessId>) -> bool {
    let parent: HashMap<ProcessId, ProcessId> = found
        .iter()
        .filter_map(|(pid, parent)| Some((*pid, (*parent)?)))
        .collect();
    let mut covered: HashSet<ProcessId> = HashSet::new();
    let mut any = false;
    for (pid, _) in found {
        if !listeners.contains(pid) {
            continue;
        }
        any = true;
        // The listener and its ancestors; stop at one already covered, which brings its own.
        let mut at = Some(*pid);
        while let Some(current) = at {
            if !covered.insert(current) {
                break;
            }
            at = parent.get(&current).copied();
        }
    }
    if !any {
        return false;
    }
    // `found` lists a parent before its children, so a descendant of a listener follows it.
    let mut below_listener: HashSet<ProcessId> = HashSet::new();
    found.iter().all(|(pid, parent)| {
        let below = listeners.contains(pid) || parent.is_some_and(|p| below_listener.contains(&p));
        if below {
            below_listener.insert(*pid);
        }
        below || covered.contains(pid)
    })
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use super::super::table::Proc;
    use super::*;

    fn proc(pid: u32, start: u64, ppid: u32) -> Proc {
        Proc {
            id: Identity {
                pid: ProcessId(pid),
                start_micros: start,
            },
            ppid: ProcessId(ppid),
            sid: None,
            pgid: None,
            comm: String::new(),
        }
    }

    fn agent() -> Identity {
        proc(100, 1000, 1).id
    }

    fn task(id: &str, marker: &str) -> (String, String) {
        (id.to_string(), marker.to_string())
    }

    fn launch(id: &str, tasks: &[(String, String)]) -> LaunchTasks {
        (id.to_string(), tasks.to_vec())
    }

    /// The agent's two shells, each with a program below it; only the program of the first
    /// listens.
    fn table() -> Table {
        Table::from_procs([
            proc(100, 1000, 1),
            proc(200, 1001, 100),
            proc(201, 1002, 200),
            proc(300, 1003, 100),
            proc(301, 1004, 300),
            // A stranger that listens and runs the same program, not below the agent.
            proc(400, 1005, 1),
        ])
    }

    fn lines(id: Identity) -> Option<String> {
        Some(
            match id.pid.0 {
                200 => "/bin/zsh -c eval 'python3 -m http.server' < /dev/null",
                300 => "/bin/zsh -c eval 'sleep 45; echo finished' < /dev/null",
                _ => "other",
            }
            .to_string(),
        )
    }

    fn listens_below_201_and_400(pids: &[ProcessId]) -> Vec<(ProcessId, u16)> {
        pids.iter()
            .filter(|pid| [201, 400].contains(&pid.0))
            .map(|pid| (*pid, 8765))
            .collect()
    }

    fn listening(
        launches: &[LaunchTasks],
        command_line: impl Fn(Identity) -> Option<String>,
    ) -> HashMap<String, ServiceTasks> {
        let agents: Vec<_> = launches.iter().map(|launch| (agent(), launch)).collect();
        listening_in(&table(), &agents, command_line, listens_below_201_and_400)
    }

    fn shape(ports: &[u16], processes: &[(u32, u64)]) -> ServiceShape {
        ServiceShape {
            ports: ports.iter().copied().collect(),
            processes: processes.iter().copied().collect(),
        }
    }

    /// What the service of [`table`] is: the shell and the program below it, listening on the one
    /// port [`listens_below_201_and_400`] gives.
    fn serve_shape() -> ServiceShape {
        shape(&[8765], &[(200, 1001), (201, 1002)])
    }

    fn service(tasks: &[(&str, ServiceShape)]) -> ServiceTasks {
        tasks
            .iter()
            .map(|(id, shape)| (id.to_string(), shape.clone()))
            .collect()
    }

    fn only(launch: &str, tasks: &[(&str, ServiceShape)]) -> HashMap<String, ServiceTasks> {
        HashMap::from([(launch.to_string(), service(tasks))])
    }

    #[test]
    fn a_task_whose_descendant_listens_is_found_by_its_marker_and_one_that_does_not_is_not() {
        let tasks = [
            task("serve", "eval 'python3 -m http.server'"),
            task("wait", "eval 'sleep 45; echo finished'"),
        ];
        assert_eq!(
            listening(&[launch("l", &tasks)], lines),
            only("l", &[("serve", serve_shape())])
        );
    }

    #[test]
    fn a_marker_no_child_of_the_agent_carries_finds_nothing() {
        // The stranger listens, but is nobody's child of the agent, and nothing carries this.
        let tasks = [task("gone", "eval 'node server.js'")];
        assert_eq!(listening(&[launch("l", &tasks)], lines), only("l", &[]));
    }

    #[test]
    fn a_child_whose_command_line_cannot_be_read_is_not_a_task_process() {
        let tasks = [task("serve", "eval 'python3 -m http.server'")];
        assert_eq!(listening(&[launch("l", &tasks)], |_| None), only("l", &[]));
    }

    /// Several launches are answered each for its own tasks, from one read of the ports.
    #[test]
    fn launches_are_answered_together_from_one_read_of_the_ports() {
        let tasks = [
            task("serve", "eval 'python3 -m http.server'"),
            task("wait", "eval 'sleep 45; echo finished'"),
        ];
        let launches = [launch("a", &tasks), launch("b", &tasks[1..])];
        let agents: Vec<_> = launches.iter().map(|launch| (agent(), launch)).collect();
        let reads = Cell::new(0);
        let answer = listening_in(&table(), &agents, lines, |pids| {
            reads.set(reads.get() + 1);
            listens_below_201_and_400(pids)
        });
        assert_eq!(reads.get(), 1);
        assert_eq!(answer["a"], service(&[("serve", serve_shape())]));
        assert!(answer["b"].is_empty());
    }

    /// Two launches with the same marker, each with an agent of its own, are answered each from its
    /// own agent's children: a listener under one is not credited to the other's task.
    #[test]
    fn a_listener_under_one_agent_is_not_credited_to_another_launchs_task() {
        let table = Table::from_procs([
            proc(100, 1000, 1),
            proc(200, 1001, 100),
            proc(201, 1002, 200),
            proc(500, 1010, 1),
            proc(600, 1011, 500),
            proc(601, 1012, 600),
        ]);
        let tasks = [task("serve", "eval 'python3 -m http.server'")];
        let (first, second) = (launch("a", &tasks), launch("b", &tasks));
        let agents = [
            (proc(100, 1000, 1).id, &first),
            (proc(500, 1010, 1).id, &second),
        ];
        let lines = |id: Identity| {
            Some(
                match id.pid.0 {
                    200 | 600 => "/bin/zsh -c eval 'python3 -m http.server' < /dev/null",
                    _ => "other",
                }
                .to_string(),
            )
        };
        let answer = listening_in(&table, &agents, lines, listens_below_201_and_400);
        assert_eq!(answer["a"], service(&[("serve", serve_shape())]));
        assert!(answer["b"].is_empty(), "601 does not listen");
        // And a launch asked about on its own is not affected by the other's listener.
        let agents = [(proc(500, 1010, 1).id, &second)];
        assert!(listening_in(&table, &agents, lines, listens_below_201_and_400)["b"].is_empty());
    }

    /// The ports a task is answered with are the union of what each of its listening processes
    /// holds: a process holding several, and processes holding some of the same ones, still make
    /// the task one entry with every port once. A process of another task adds none.
    #[test]
    fn a_task_is_answered_with_the_union_of_its_listeners_ports() {
        let tasks = [task("serve", "eval 'python3 -m http.server'")];
        let only_launch = launch("l", &tasks);
        let agents = [(agent(), &only_launch)];
        let ports = |pids: &[ProcessId]| -> Vec<(ProcessId, u16)> {
            pids.iter()
                .flat_map(|pid| match pid.0 {
                    200 => vec![(*pid, 80), (*pid, 8080)],
                    201 => vec![(*pid, 8080), (*pid, 9000)],
                    // The other task's program, and the stranger.
                    301 | 400 => vec![(*pid, 7000)],
                    _ => vec![],
                })
                .collect()
        };
        let answer = listening_in(&table(), &agents, lines, ports);
        assert_eq!(
            answer["l"],
            service(&[(
                "serve",
                shape(&[80, 8080, 9000], &[(200, 1001), (201, 1002)])
            )])
        );
    }

    /// Whether the one task `serve`, whose root shells are `roots`, counts as listening, when the
    /// agent (pid 100) has the processes `tree` (pid, parent pid) below it and `listeners` listen.
    fn counts(tree: &[(u32, u32)], roots: &[u32], listeners: &[u32]) -> bool {
        let table = Table::from_procs(
            std::iter::once(proc(100, 1000, 1)).chain(
                tree.iter()
                    .enumerate()
                    .map(|(at, (pid, ppid))| proc(*pid, 1001 + at as u64, *ppid)),
            ),
        );
        let tasks = [task("serve", "eval 'pnpm verify'")];
        let only_launch = launch("l", &tasks);
        let agents = [(agent(), &only_launch)];
        let lines = |id: Identity| {
            Some(if roots.contains(&id.pid.0) {
                "/bin/zsh -c eval 'pnpm verify' < /dev/null".to_string()
            } else {
                "other".to_string()
            })
        };
        let ports = |pids: &[ProcessId]| -> Vec<(ProcessId, u16)> {
            pids.iter()
                .filter(|pid| listeners.contains(&pid.0))
                .map(|pid| (*pid, 8765))
                .collect()
        };
        listening_in(&table, &agents, lines, ports)["l"].contains_key("serve")
    }

    /// A task counts only when something of it listens and everything else is an ancestor or a
    /// descendant of a listener; work running beside a test server (the verify case) is not a
    /// service, however many servers its steps start.
    #[test]
    fn a_task_counts_only_when_every_process_is_a_listener_or_an_ancestor_or_descendant_of_one() {
        // What the tree looks like, the tree as (pid, parent), roots, listeners, whether it counts.
        type Case<'a> = (&'a str, &'a [(u32, u32)], &'a [u32], &'a [u32], bool);
        let cases: [Case; 7] = [
            // shell -> runner -> listener
            (
                "runner waiting on a listener",
                &[(200, 100), (201, 200), (202, 201)],
                &[200],
                &[202],
                true,
            ),
            // shell -> listener -> helper -> grandchild
            (
                "a helper below the listener, however deep",
                &[(200, 100), (201, 200), (202, 201), (203, 202)],
                &[200],
                &[201],
                true,
            ),
            // shell -> runner -> { listener, tsc }
            (
                "a worker beside the listener",
                &[(200, 100), (201, 200), (202, 201), (203, 201)],
                &[200],
                &[202],
                false,
            ),
            // shell -> { runner -> listener, other }
            (
                "a sibling of the listener's runner",
                &[(200, 100), (201, 200), (202, 201), (203, 200)],
                &[200],
                &[202],
                false,
            ),
            ("no listener", &[(200, 100), (201, 200)], &[200], &[], false),
            // two root shells, only the first with a listener
            (
                "a root shell with no listener",
                &[(200, 100), (201, 200), (300, 100), (301, 300)],
                &[200, 300],
                &[201],
                false,
            ),
            // two root shells, each with a listener
            (
                "every root shell with a listener",
                &[(200, 100), (201, 200), (300, 100), (301, 300)],
                &[200, 300],
                &[201, 301],
                true,
            ),
        ];
        for (name, tree, roots, listeners, expected) in cases {
            assert_eq!(counts(tree, roots, listeners), expected, "{name}");
        }
    }

    /// A task found running a service is answered with every process of its tree by pid and start
    /// time, the helpers below the listener and the runner above it among them, and with the ports
    /// of the listening ones only. A process that ended and one that took its pid later are not the
    /// same process.
    #[test]
    fn the_shape_holds_every_process_of_the_tree_by_pid_and_start_time() {
        let tasks = [task("serve", "eval 'python3 -m http.server'")];
        let only_launch = launch("l", &tasks);
        let agents = [(agent(), &only_launch)];
        let lines = |id: Identity| {
            Some(if id.pid.0 == 200 {
                "/bin/zsh -c eval 'python3 -m http.server' < /dev/null".to_string()
            } else {
                "other".to_string()
            })
        };
        let ports = |pids: &[ProcessId]| -> Vec<(ProcessId, u16)> {
            pids.iter()
                .filter(|pid| pid.0 == 202)
                .map(|pid| (*pid, 8000))
                .collect()
        };
        // Shell 200 -> runner 201 -> listener 202 -> helper 203, and an unrelated 300.
        let ask = |helper_start: u64| {
            let table = Table::from_procs([
                proc(100, 1000, 1),
                proc(200, 1001, 100),
                proc(201, 1002, 200),
                proc(202, 1003, 201),
                proc(203, helper_start, 202),
                proc(300, 1005, 100),
            ]);
            listening_in(&table, &agents, lines, ports)["l"]["serve"].clone()
        };
        assert_eq!(
            ask(1004),
            shape(
                &[8000],
                &[(200, 1001), (201, 1002), (202, 1003), (203, 1004)]
            )
        );
        assert_ne!(
            ask(1004),
            ask(1006),
            "a helper started in place of the first"
        );
    }
}
