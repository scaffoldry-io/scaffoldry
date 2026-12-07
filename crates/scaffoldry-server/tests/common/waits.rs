//! What the database's backends wait on while a bulk job runs. Test-side diagnostics only: it reads `pg_stat_activity` on a
//! connection of its own and changes nothing.
//!
//! A sampler thread polls the view about every 10 ms and keeps each backend that is doing something, with the time it saw it. The
//! report then answers two questions from those samples: what was the database doing during each slow PATCH, and what did the
//! job's own transactions wait on, most of all the slow ones.
//!
//! The server and the job runner share one process and one pool, so `application_name` does not tell a person's backend from a
//! job's. A transaction that is seen running the person's own `UPDATE` is the person's. Every other client backend is the job's. A
//! person's transaction that was never seen at its `UPDATE` (the samples are 10 ms apart, a PATCH is about 20 ms) is counted as the
//! job's, so the person's side is a lower bound. The table "What each side ran" prints the statements so a reader can check the split.
#![allow(dead_code)]

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const EVERY: Duration = Duration::from_millis(10);

pub struct Sample {
    pub at: Instant,
    pub pid: i32,
    pub kind: String,
    pub state: String,
    pub wait: String,
    pub query: String,
    /// Seconds the backend's transaction had been open when the sample was read, and when it began (seconds since the epoch).
    pub xact_age: Option<f64>,
    pub xact_start: Option<f64>,
    /// `person`, `job`, `job: gin_clean_pending_list`, or `other: ` and the name of a background process. Set when the sampler ends.
    pub side: String,
}

impl Sample {
    /// What the backend was doing: its wait event, or the state when it waits on nothing.
    pub fn doing(&self) -> String {
        if self.side.contains("gin_clean") {
            return format!("{} [gin_clean_pending_list]", if self.wait.is_empty() { "running on a CPU" } else { &self.wait });
        }
        if !self.wait.is_empty() {
            self.wait.clone()
        } else if self.state == "idle in transaction" {
            "idle in transaction (the application's turn)".to_string()
        } else {
            "running on a CPU".to_string()
        }
    }
}

pub struct Sampler {
    stop: Arc<AtomicBool>,
    handle: std::thread::JoinHandle<(Vec<Sample>, i64)>,
    pub started: Instant,
}

/// What a sampler saw, and the moments a job's progress moved.
pub struct Sampled {
    pub started: Instant,
    pub samples: Vec<Sample>,
    /// Queries the sampler ran. Each is one transaction in the database's counters.
    pub queries: i64,
}

impl Sampler {
    pub fn start(url: &str) -> Sampler {
        let stop = Arc::new(AtomicBool::new(false));
        let (flag, url) = (stop.clone(), url.to_string());
        let started = Instant::now();
        let handle = std::thread::spawn(move || {
            let mut config: postgres::Config = url.parse().expect("the database url");
            config.application_name("wait-sampler");
            let mut c = config.connect(postgres::NoTls).expect("database");
            let sql = "SELECT pid, backend_type, COALESCE(state, ''), COALESCE(wait_event_type || ':' || wait_event, ''), left(COALESCE(query, ''), 60), \
                       extract(epoch from xact_start)::float8, extract(epoch from clock_timestamp())::float8 \
                       FROM pg_stat_activity \
                       WHERE pid <> pg_backend_pid() AND (datname = current_database() OR datname IS NULL) \
                       AND ((backend_type IN ('client backend', 'autovacuum worker') AND COALESCE(state, '') <> 'idle') \
                            OR (backend_type NOT IN ('client backend', 'autovacuum worker', 'autovacuum launcher', 'logical replication launcher', 'background writer') \
                                AND COALESCE(wait_event, '') NOT LIKE '%Main' AND COALESCE(wait_event, '') <> '') \
                            OR (backend_type = 'background writer' AND COALESCE(wait_event, '') NOT IN ('BgwriterHibernate', 'BgwriterMain')))";
            let (mut samples, mut queries) = (Vec::new(), 0i64);
            while !flag.load(Ordering::SeqCst) {
                let tick = Instant::now();
                let rows = c.query(sql, &[]).expect("pg_stat_activity");
                let at = Instant::now();
                queries += 1;
                for r in rows {
                    let query: String = r.get(4);
                    // The test's own probes: the job watch and the helpers that read results.
                    if query.starts_with("SELECT state, progress_done") || query.contains("pg_stat_") {
                        continue;
                    }
                    let (start, now): (Option<f64>, f64) = (r.get(5), r.get(6));
                    samples.push(Sample {
                        at,
                        pid: r.get(0),
                        kind: r.get(1),
                        state: r.get(2),
                        wait: r.get(3),
                        query,
                        xact_age: start.map(|s| now - s),
                        xact_start: start,
                        side: String::new(),
                    });
                }
                if let Some(rest) = EVERY.checked_sub(tick.elapsed()) {
                    std::thread::sleep(rest);
                }
            }
            (samples, queries)
        });
        Sampler { stop, handle, started }
    }
    pub fn finish(self) -> Sampled {
        self.stop.store(true, Ordering::SeqCst);
        let (mut samples, queries) = self.handle.join().expect("the sampler");
        // A person's PATCH is the one record's `UPDATE dataset_records SET data = $1`. The job's pages write with `UPDATE dataset_records r`.
        // A transaction seen running the person's statement is the person's in every sample, so its reads and its history rows count too.
        let person: std::collections::HashSet<(i32, u64)> =
            samples.iter().filter(|s| s.query.starts_with("UPDATE dataset_records SET data = $1")).filter_map(|s| s.xact_start.map(|x| (s.pid, x.to_bits()))).collect();
        for s in &mut samples {
            s.side = if s.kind != "client backend" {
                format!("other: {}", s.kind)
            } else if s.xact_start.is_some_and(|x| person.contains(&(s.pid, x.to_bits()))) {
                "person".to_string()
            } else if s.query.contains("gin_clean_pending_list") {
                "job: gin_clean_pending_list".to_string()
            } else {
                "job".to_string()
            };
        }
        Sampled { started: self.started, samples, queries }
    }
}

/// `3 x Lock:tuple, 5 x running on a CPU`, most first.
fn tally<'a>(samples: impl Iterator<Item = &'a Sample>) -> String {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for s in samples {
        *counts.entry(s.doing()).or_default() += 1;
    }
    if counts.is_empty() {
        return "-".to_string();
    }
    let mut v: Vec<_> = counts.into_iter().collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    v.iter().map(|(k, n)| format!("{n} x {k}")).collect::<Vec<_>>().join(", ")
}

fn secs_since(t: Instant, start: Instant) -> String {
    format!("{:.1}", t.saturating_duration_since(start).as_secs_f64())
}

impl Sampled {
    /// Every sample, side by side: how many samples of each side's backends sat on each wait event, over the whole run.
    pub fn overall(&self, title: &str) {
        println!("\n{title}: what the backends were doing, over the whole run ({} samples taken about every 10 ms; one sample is one backend seen busy once)", self.samples.len());
        println!("| Side | Samples | What they were doing |");
        println!("| --- | --- | --- |");
        let mut sides: BTreeMap<String, Vec<&Sample>> = BTreeMap::new();
        for s in &self.samples {
            sides.entry(s.side.clone()).or_default().push(s);
        }
        for (side, v) in &sides {
            println!("| {side} | {} | {} |", v.len(), tally(v.iter().copied()));
        }
        println!("\n{title}: What each side ran (the first 60 characters of the statement, most seen first)");
        println!("| Side | Samples | Statement |");
        println!("| --- | --- | --- |");
        let mut by_query: BTreeMap<(String, String), usize> = BTreeMap::new();
        for s in self.samples.iter().filter(|s| s.kind == "client backend") {
            *by_query.entry((s.side.clone(), s.query.replace('\n', " "))).or_default() += 1;
        }
        let mut v: Vec<_> = by_query.into_iter().collect();
        v.sort_by_key(|b| std::cmp::Reverse(b.1));
        for ((side, q), n) in v.into_iter().take(10) {
            println!("| {side} | {n} | {q} |");
        }
    }

    /// The job's transactions as seen from outside: a backend that keeps one transaction open across samples. The longest are printed,
    /// and every one of `slow` or more. The time is the age the transaction had at the last sample, so a lower bound.
    pub fn job_transactions(&self, title: &str, slow: Duration) {
        let mut tx: BTreeMap<(i32, u64), Vec<&Sample>> = BTreeMap::new();
        for s in self.samples.iter().filter(|s| s.kind == "client backend" && s.side.starts_with("job")) {
            if let Some(start) = s.xact_start {
                tx.entry((s.pid, start.to_bits())).or_default().push(s);
            }
        }
        let mut rows: Vec<(f64, Instant, i32, Vec<&Sample>)> = tx
            .into_iter()
            .map(|((pid, _), v)| {
                let age = v.iter().filter_map(|s| s.xact_age).fold(0.0, f64::max);
                let first = v.first().map(|s| s.at - Duration::from_secs_f64(s.xact_age.unwrap_or(0.0))).unwrap_or(self.started);
                (age, first, pid, v)
            })
            .collect();
        rows.sort_by(|a, b| b.0.total_cmp(&a.0));
        let over = rows.iter().filter(|r| r.0 >= slow.as_secs_f64()).count();
        println!("\n{title}: the job's transactions seen from outside: {} seen, {over} open for {} ms or more. The longest, with what they waited on:", rows.len(), slow.as_millis());
        println!("| Began (s into the run) | Backend | Open for (ms, at least) | Samples | What it was doing |");
        println!("| --- | --- | --- | --- | --- |");
        for (age, first, pid, v) in rows.iter().take(over.clamp(5, 25)) {
            println!("| {} | {pid} | {:.0} | {} | {} |", secs_since(*first, self.started), age * 1000.0, v.len(), tally(v.iter().copied()));
        }
        // Whatever else the database did while those slow transactions were open.
        if over > 0 {
            let windows: Vec<(Instant, Instant)> = rows.iter().filter(|r| r.0 >= slow.as_secs_f64()).map(|r| (r.1, r.3.last().unwrap().at)).collect();
            let inside = |s: &Sample| windows.iter().any(|(a, b)| s.at >= *a && s.at <= *b);
            println!("\n{title}: while those slow transactions were open, the other backends were doing:");
            println!("| Side | Samples | What they were doing |");
            println!("| --- | --- | --- |");
            let mut sides: BTreeMap<String, Vec<&Sample>> = BTreeMap::new();
            for s in self.samples.iter().filter(|s| inside(s)) {
                sides.entry(s.side.clone()).or_default().push(s);
            }
            for (side, v) in &sides {
                println!("| {side} | {} | {} |", v.len(), tally(v.iter().copied()));
            }
        }
    }

    /// For each PATCH of `slow` or more: what the backends were doing in its window, by side. `patches` is (start, how long).
    pub fn patches(&self, title: &str, patches: &[(Instant, Duration)], slow: Duration) {
        let mut slow_ones: Vec<&(Instant, Duration)> = patches.iter().filter(|p| p.1 > slow).collect();
        slow_ones.sort_by_key(|p| p.0);
        println!("\n{title}: {} of {} PATCHes while the job ran took over {} ms. For each, what the backends were doing from its start to its end:", slow_ones.len(), patches.len(), slow.as_millis());
        println!("| At (s into the run) | PATCH (ms) | Person | Job | Other |");
        println!("| --- | --- | --- | --- | --- |");
        let mut person_total: BTreeMap<String, usize> = BTreeMap::new();
        for (start, took) in slow_ones {
            let end = *start + *took;
            let inside: Vec<&Sample> = self.samples.iter().filter(|s| s.at >= *start && s.at <= end).collect();
            let of = |side: &str| tally(inside.iter().copied().filter(|s| s.side == side || (side == "job" && s.side.starts_with("job"))));
            let other = tally(inside.iter().copied().filter(|s| s.side.clone().starts_with("other")));
            for s in inside.iter().filter(|s| s.side == "person") {
                *person_total.entry(s.doing()).or_default() += 1;
            }
            println!("| {} | {:.0} | {} | {} | {} |", secs_since(*start, self.started), took.as_secs_f64() * 1000.0, of("person"), of("job"), other);
        }
        // The same for the quick ones, to compare what a person's backend does when nothing is wrong.
        let fast: Vec<&(Instant, Duration)> = patches.iter().filter(|p| p.1 <= slow).collect();
        let mut fast_total: BTreeMap<String, usize> = BTreeMap::new();
        for (start, took) in &fast {
            let end = *start + *took;
            for s in self.samples.iter().filter(|s| s.at >= *start && s.at <= end && s.side == "person") {
                *fast_total.entry(s.doing()).or_default() += 1;
            }
        }
        let show = |m: &BTreeMap<String, usize>, n: usize| {
            if n == 0 || m.is_empty() {
                return "-".to_string();
            }
            let mut v: Vec<_> = m.iter().collect();
            v.sort_by(|a, b| b.1.cmp(a.1));
            v.iter().map(|(k, c)| format!("{:.1} x {k}", **c as f64 / n as f64)).collect::<Vec<_>>().join(", ")
        };
        println!("\n{title}: the person's backend, samples a PATCH, on average");
        println!("| PATCHes | How many | Per PATCH |");
        println!("| --- | --- | --- |");
        println!("| over {} ms | {} | {} |", slow.as_millis(), patches.len() - fast.len(), show(&person_total, patches.len() - fast.len()));
        println!("| {} ms or less | {} | {} |", slow.as_millis(), fast.len(), show(&fast_total, fast.len()));
    }
}
