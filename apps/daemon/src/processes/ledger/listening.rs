//! Which of an agent's background tasks run a service: one with a process listening on a TCP
//! port. The agent says what a task's command is and its provider says what that command's
//! processes carry in their command line ([`crate::adapter::AgentProvider::task_process_marker`]);
//! this finds them among the agent's direct children and what descends from those, and reads
//! their ports. Every launch asked about is answered from one read of the table and one read of
//! the processes' sockets.

use std::collections::{HashMap, HashSet};

use super::table::{self, Identity, Table};
use super::ProcessLedger;
use crate::platform::proc::ProcessId;

/// One launch's background tasks to look at: each task's id with the marker its processes carry.
pub type LaunchTasks = (String, Vec<(String, String)>);

impl ProcessLedger {
    /// For each of `launches`, the ids among its tasks whose processes listen on a TCP port now,
    /// by launch id. A launch whose answer cannot be told (it is not followed or its agent is not
    /// running) is left out, as is every launch when the table cannot be read, so the caller
    /// leaves what it knew as it was. Reads the table and the processes' sockets: **blocks**.
    pub fn tasks_listening(&self, launches: &[LaunchTasks]) -> HashMap<String, HashSet<String>> {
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
/// whose command line holds its marker, and their descendants.
fn listening_in(
    table: &Table,
    agents: &[(Identity, &LaunchTasks)],
    command_line: impl Fn(Identity) -> Option<String>,
    ports: impl Fn(&[ProcessId]) -> Vec<(ProcessId, u16)>,
) -> HashMap<String, HashSet<String>> {
    let mut children: HashMap<ProcessId, Vec<Identity>> = HashMap::new();
    for proc in table.procs() {
        if let Some(parent) = table.parent(proc) {
            children.entry(parent.id.pid).or_default().push(proc.id);
        }
    }
    let mut lines: HashMap<Identity, Option<String>> = HashMap::new();
    // Each task's processes, by launch and task.
    let mut processes: Vec<(&str, &str, Vec<ProcessId>)> = Vec::new();
    for (agent, (launch, tasks)) in agents {
        let direct = children.get(&agent.pid).map(Vec::as_slice).unwrap_or(&[]);
        for (task, marker) in tasks {
            let mut found: Vec<ProcessId> = Vec::new();
            for child in direct {
                let line = lines.entry(*child).or_insert_with(|| command_line(*child));
                if line
                    .as_deref()
                    .is_some_and(|line| line.contains(marker.as_str()))
                {
                    found.push(child.pid);
                }
            }
            // Each pid is walked once: a reused pid with an equal start time can close a cycle.
            let mut seen: HashSet<ProcessId> = found.iter().copied().collect();
            let mut next = 0;
            while next < found.len() {
                if let Some(below) = children.get(&found[next]) {
                    for id in below {
                        if seen.insert(id.pid) {
                            found.push(id.pid);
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
        .flat_map(|(_, _, pids)| pids.iter().copied())
        .collect();
    let listeners: HashSet<ProcessId> = if every.is_empty() {
        HashSet::new()
    } else {
        let every: Vec<ProcessId> = every.into_iter().collect();
        ports(&every).into_iter().map(|(pid, _)| pid).collect()
    };
    let mut listening: HashMap<String, HashSet<String>> = agents
        .iter()
        .map(|(_, (launch, _))| (launch.clone(), HashSet::new()))
        .collect();
    for (launch, task, pids) in processes {
        if pids.iter().any(|pid| listeners.contains(pid)) {
            listening
                .entry(launch.to_string())
                .or_default()
                .insert(task.to_string());
        }
    }
    listening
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
    ) -> HashMap<String, HashSet<String>> {
        let agents: Vec<_> = launches.iter().map(|launch| (agent(), launch)).collect();
        listening_in(&table(), &agents, command_line, listens_below_201_and_400)
    }

    fn only(launch: &str, ids: &[&str]) -> HashMap<String, HashSet<String>> {
        HashMap::from([(
            launch.to_string(),
            ids.iter().map(|id| id.to_string()).collect(),
        )])
    }

    #[test]
    fn a_task_whose_descendant_listens_is_found_by_its_marker_and_one_that_does_not_is_not() {
        let tasks = [
            task("serve", "eval 'python3 -m http.server'"),
            task("wait", "eval 'sleep 45; echo finished'"),
        ];
        assert_eq!(
            listening(&[launch("l", &tasks)], lines),
            only("l", &["serve"])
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
        assert_eq!(answer["a"], HashSet::from(["serve".to_string()]));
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
        assert_eq!(answer["a"], HashSet::from(["serve".to_string()]));
        assert!(answer["b"].is_empty(), "601 does not listen");
        // And a launch asked about on its own is not affected by the other's listener.
        let agents = [(proc(500, 1010, 1).id, &second)];
        assert!(listening_in(&table, &agents, lines, listens_below_201_and_400)["b"].is_empty());
    }

    /// A process a task's own tree holds twice over (listening on more than one port, or the
    /// shell and the program both listening) still counts the task once.
    #[test]
    fn a_task_whose_processes_listen_on_several_ports_is_found_once() {
        let tasks = [task("serve", "eval 'python3 -m http.server'")];
        let only_launch = launch("l", &tasks);
        let agents = [(agent(), &only_launch)];
        let ports = |pids: &[ProcessId]| -> Vec<(ProcessId, u16)> {
            pids.iter()
                .filter(|pid| [200, 201].contains(&pid.0))
                .flat_map(|pid| [(*pid, 80), (*pid, 8080)])
                .collect()
        };
        let answer = listening_in(&table(), &agents, lines, ports);
        assert_eq!(answer["l"], HashSet::from(["serve".to_string()]));
    }
}
