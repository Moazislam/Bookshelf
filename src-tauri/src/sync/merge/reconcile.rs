use super::*;
use std::cmp::Ordering;

// Compare units in wire order. Numeric columns stay numeric across JSON round trips.
fn compare(left: &Value, right: &Value) -> Ordering {
    match (left, right) {
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Less,
        (_, Value::Null) => Ordering::Greater,
        (Value::Number(a), Value::Number(b)) => match (a.as_i64(), b.as_i64()) {
            (Some(a), Some(b)) => a.cmp(&b),
            _ => a.as_f64().partial_cmp(&b.as_f64()).unwrap_or(Ordering::Equal),
        },
        (Value::String(a), Value::String(b)) => a.cmp(b),
        // A queue shortened by a cascade must lose to the complete list at the same stamp.
        (Value::Array(a), Value::Array(b)) if a.len() != b.len() => a.len().cmp(&b.len()),
        (Value::Array(a), Value::Array(b)) => {
            a.iter().zip(b).map(|(x, y)| compare(x, y)).find(|o| !o.is_eq()).unwrap_or_else(|| a.len().cmp(&b.len()))
        }
        _ => left.to_string().cmp(&right.to_string()),
    }
}

fn combine(a: &mut Row, b: Row) {
    a.presence = std::mem::take(&mut a.presence).max(b.presence);
    for (name, field) in b.fields {
        let old = a.fields.entry(name).or_default();
        if field.stamp.cmp(&old.stamp).then_with(|| compare(&field.value, &old.value)).is_gt() {
            *old = field;
        }
    }
    for (name, value) in b.immutable {
        let old = a.immutable.entry(name).or_default();
        if compare(&value, old).is_gt() {
            *old = value;
        }
    }
}

impl State {
    pub(super) fn resolve<'a>(&'a self, tbl: &str, mut key: &'a str) -> &'a str {
        while let Some(next) = self.aliases.get(&(tbl.into(), key.into())) {
            key = next;
        }
        key
    }

    fn union(&mut self, tbl: &str, a: &str, b: &str) {
        let a = self.resolve(tbl, a);
        let b = self.resolve(tbl, b);
        if a != b {
            self.aliases.insert((tbl.into(), a.max(b).into()), a.min(b).into());
        }
    }

    fn flatten(&mut self) {
        // Each target sorts before its alias, so one sorted pass compresses chains.
        for id in self.aliases.keys().cloned().collect::<Vec<_>>() {
            let target = self.resolve(&id.0, &id.1).to_owned();
            self.aliases.insert(id, target);
        }
    }

    fn key(&self, tbl: &str, key: &str) -> String {
        if let Some(Table { key: Key::Link { left, parent, .. }, .. }) = table(tbl)
            && let Some((a, b)) = key.split_once('|')
        {
            let first = if *left == "document_id" { self.resolve("documents", a) } else { a };
            return format!("{first}|{}", self.resolve(parent, b));
        }
        self.resolve(tbl, key).into()
    }

    fn resolve_ref(&self, v: &mut Value) {
        if let Some(key) = v.as_str() {
            *v = self.resolve("documents", key).into();
        }
    }

    fn insert(&mut self, mut row: Row) {
        if !self.aliases.is_empty() {
            row.key = self.key(&row.tbl, &row.key);
            if let Some(v) = row.immutable.get_mut("document_id") {
                self.resolve_ref(v);
            }
            if let Some(f) = row.fields.get_mut("document_id") {
                self.resolve_ref(&mut f.value);
            }
            if let Some(q) = row.fields.get_mut("value").and_then(|f| f.value.as_array_mut()) {
                for k in q {
                    self.resolve_ref(k);
                }
            }
        }
        match self.rows.entry((row.tbl.clone(), row.key.clone())) {
            std::collections::btree_map::Entry::Occupied(mut e) => combine(e.get_mut(), row),
            std::collections::btree_map::Entry::Vacant(e) => {
                e.insert(row);
            }
        }
    }

    fn tombstone(&mut self, tbl: &str, key: &str, stamp: &Stamp) {
        let key = self.key(tbl, key);
        let old = self.deleted.entry((tbl.into(), key)).or_default();
        if stamp > old {
            *old = stamp.clone();
        }
    }

    fn alive(&self, id: &Id, row: &Row) -> bool {
        self.deleted.get(id).is_none_or(|stamp| row.stamps().any(|s| s > stamp))
    }

    fn duplicates(&mut self, files: &storage::Files) {
        let mut seen = BTreeMap::new();
        let mut pairs = vec![];
        for (id, row) in &self.rows {
            if !self.alive(id, row) {
                continue;
            }
            let name = match row.tbl.as_str() {
                "tags" => {
                    // SQLite NOCASE stops folding at NUL, then compares the original byte lengths.
                    let name = row.value("name").as_str().unwrap_or_default();
                    let prefix = name.split_once('\0').map_or(name, |(prefix, _)| prefix);
                    format!("{}:{}", name.len(), prefix.to_ascii_lowercase())
                }
                "documents" => row.value("content").get(0).and_then(Value::as_str).unwrap_or_default().to_owned(),
                _ => continue,
            };
            if let Some(other) = seen.insert((row.tbl.clone(), name), row.key.clone()) {
                pairs.push((row.tbl.clone(), row.key.clone(), other));
            }
        }
        // A local edition can still own a hash after another edition wins on the wire.
        for (key, file) in files {
            if !file.remote
                && let Some(other) = seen.get(&("documents".into(), file.hash.clone()))
            {
                let key = self.resolve("documents", key);
                let id = ("documents".into(), key.to_owned());
                if key != other && self.rows.get(&id).is_some_and(|r| self.alive(&id, r)) {
                    pairs.push((id.0, id.1, other.clone()));
                }
            }
        }
        if pairs.is_empty() {
            return;
        }
        for (tbl, a, b) in pairs {
            self.union(&tbl, &a, &b);
        }
        self.flatten();
        for row in std::mem::take(&mut self.rows).into_values() {
            self.insert(row);
        }
        for ((tbl, key), stamp) in std::mem::take(&mut self.deleted) {
            self.tombstone(&tbl, &key, &stamp);
        }
    }
}

fn parents(row: &Row) -> Vec<Id> {
    let mut ids = vec![];
    if let Some(k) = row.immutable.get("document_id").and_then(Value::as_str) {
        ids.push(("documents".into(), k.into()));
    }
    if let Some(Table { key: Key::Link { left, parent, .. }, .. }) = table(&row.tbl)
        && let Some((a, b)) = row.key.split_once('|')
    {
        let first = if *left == "document_id" { "documents" } else { "notes" };
        ids.push((first.into(), a.into()));
        ids.push(((*parent).into(), b.into()));
    }
    ids
}

fn references(row: &Row) -> impl Iterator<Item = (&'static str, Id)> + '_ {
    [("parent_id", "collections"), ("document_id", "documents"), ("highlight_id", "highlights")].into_iter().filter_map(|(name, tbl)| {
        let key = row.fields.get(name)?.value.as_str()?;
        Some((name, (tbl.into(), key.into())))
    })
}

// Include cascading children as well as nullable references (notes) and
// indirect children such as note tags. The other device may have lost all of them.
pub(super) fn restamp_books(state: &mut State, keys: &[String], origin: &str, clock: &mut i64) -> AppResult<()> {
    let mut children = BTreeMap::<Id, Vec<Id>>::new();
    for (id, row) in &state.rows {
        for parent in parents(row).into_iter().chain(references(row).map(|(_, id)| id)) {
            children.entry(parent).or_default().push(id.clone());
        }
    }
    let mut pending: Vec<Id> = keys.iter().map(|k| ("documents".into(), k.clone())).collect();
    let mut seen = BTreeSet::new();
    *clock = (*clock).max(now_ms());
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        if let Some(row) = state.rows.get_mut(&id) {
            advance(clock)?;
            row.presence = Stamp { clock: *clock, origin: origin.into() };
            for field in row.fields.values_mut() {
                field.stamp.clone_from(&row.presence);
            }
        }
        pending.extend(children.remove(&id).into_iter().flatten());
    }
    Ok(())
}

// Follow both kinds of foreign key. Clearing a missing reference can remove
// the only stamp that kept a row alive, which can in turn orphan its children.
fn reconcile_children(state: &mut State, resend: &mut BTreeSet<Id>) {
    let mut children = BTreeMap::<Id, Vec<(Id, Option<&str>)>>::new();
    for (id, row) in &state.rows {
        for parent in parents(row) {
            children.entry(parent).or_default().push((id.clone(), None));
        }
        for (field, parent) in references(row) {
            children.entry(parent).or_default().push((id.clone(), Some(field)));
        }
    }
    let mut missing: Vec<_> = children.keys().filter(|id| !state.rows.contains_key(*id)).cloned().collect();
    while let Some(parent) = missing.pop() {
        for (id, field) in children.remove(&parent).into_iter().flatten() {
            let Some(row) = state.rows.get_mut(&id) else { continue };
            if let Some(field) = field {
                row.fields.insert(field.into(), Field::default());
                if state.deleted.get(&id).is_none_or(|s| row.stamps().any(|stamp| stamp > s)) {
                    continue;
                }
            }
            state.rows.remove(&id);
            missing.push(id);
        }
    }
    let mut pending: Vec<_> = resend.iter().cloned().collect();
    while let Some(parent) = pending.pop() {
        for (id, _) in children.remove(&parent).into_iter().flatten() {
            if resend.insert(id.clone()) {
                pending.push(id);
            }
        }
    }
    let queue = ("settings".into(), "library.queue".into());
    if let Some(mut row) = state.rows.remove(&queue) {
        if let Some(q) = row.fields.get_mut("value").and_then(|f| f.value.as_array_mut()) {
            let mut seen = BTreeSet::new();
            q.retain(|v| {
                v.as_str().is_some_and(|k| {
                    let id = ("documents".into(), k.into());
                    if resend.contains(&id) {
                        resend.insert(queue.clone());
                    }
                    state.rows.contains_key(&id) && seen.insert(id)
                })
            });
        }
        state.rows.insert(queue, row);
    }
}

fn repair_loops(rows: &mut Rows, clock: &mut i64) {
    let mut done = BTreeSet::new();
    let mut cuts = vec![];
    for start in rows.keys().filter(|id| id.0 == "collections") {
        let mut path = vec![];
        let mut current = start.clone();
        while let Some(row) = rows.get(&current) {
            if !done.insert(current.clone()) {
                if let Some(i) = path.iter().position(|k| k == &current)
                    && let Some(cycle) = path.get(i..)
                    && let Some(cut) =
                        cycle.iter().max_by_key(|k| (rows.get(*k).and_then(|r| r.fields.get("parent_id")).map(|f| &f.stamp), *k))
                {
                    cuts.push(cut.clone());
                }
                break;
            }
            path.push(current);
            let Some(parent) = row.value("parent_id").as_str() else { break };
            current = ("collections".into(), parent.into());
        }
    }
    for id in cuts {
        if let Some(f) = rows.get_mut(&id).and_then(|r| r.fields.get_mut("parent_id")) {
            f.value = Value::Null;
            f.stamp.clock = f.stamp.clock.saturating_add(1);
            *clock = (*clock).max(f.stamp.clock);
        }
    }
}

pub(super) fn join(before: &State, delta: &Delta, files: &storage::Files, clock: &mut i64, summary: &mut Summary) -> (State, BTreeSet<Id>) {
    let mut state = State { aliases: before.aliases.clone(), ..State::default() };
    for a in &delta.aliases {
        if table(&a.tbl).is_some() {
            state.union(&a.tbl, &a.alias_key, &a.key);
        }
    }
    state.flatten();
    for row in before.rows.values().chain(&delta.rows) {
        if table(&row.tbl).is_some() {
            state.insert(row.clone());
        }
    }
    for ((tbl, key), s) in &before.deleted {
        state.tombstone(tbl, key, s);
    }
    for t in &delta.tombstones {
        if table(&t.tbl).is_some() {
            state.tombstone(&t.tbl, &t.key, &t.stamp);
        }
    }
    state.duplicates(files);
    let mut resend = BTreeSet::new();
    state.rows.retain(|id, r| {
        // A local reimport can have cascaded children before its delete was ever sent.
        if before.rows.get(id).is_some_and(|old| old.presence < r.presence) {
            resend.insert(id.clone());
        }
        if let Some(s) = state.deleted.get(id) {
            if !r.stamps().any(|stamp| stamp > s) {
                return false;
            }
            // Remember rejected tombstones so replay never bumps the sequence twice.
            if before.deleted.get(id) != Some(s) {
                resend.insert(id.clone());
            }
        }
        true
    });
    reconcile_children(&mut state, &mut resend);
    repair_loops(&mut state.rows, clock);
    let old: BTreeSet<_> = files.keys().map(|key| state.resolve("documents", key)).collect();
    let incoming: BTreeSet<_> = delta.rows.iter().filter(|r| r.tbl == "documents").map(|r| state.resolve("documents", &r.key)).collect();
    for key in incoming {
        if state.rows.contains_key(&("documents".into(), key.to_owned())) {
            if old.contains(key) {
                summary.books_matched.push(key.to_owned());
            } else {
                summary.books_added.push(key.to_owned());
            }
        }
    }
    let mut survivors = BTreeSet::new();
    for key in files.keys() {
        let target = state.resolve("documents", key);
        if !state.rows.contains_key(&("documents".into(), target.into())) || !survivors.insert(target) {
            summary.books_removed.push(key.clone());
        }
    }
    for id in state.aliases.keys() {
        if id.0 == "tags" && !before.aliases.contains_key(id) {
            summary.tags_merged.push(id.1.clone());
        }
    }
    (state, resend)
}
