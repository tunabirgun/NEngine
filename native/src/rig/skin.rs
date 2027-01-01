//! Four influences per vertex, independent of the skeleton size.
use super::*;

fn normalized(row: &Weights) -> bool {
    row.iter().all(|w| (0.0..=1.0).contains(w)) && (row.iter().sum::<f32>() - 1.).abs() <= 1e-5
}

fn valid_indices(ids: Indices, row: &Weights, count: usize) -> bool {
    let mut used = 0u64;
    for (id, &weight) in ids.into_iter().zip(row) {
        if id as usize >= count {
            return false;
        }
        if weight > 0. {
            let bit = 1u64 << id;
            if used & bit != 0 {
                return false;
            }
            used |= bit;
        }
    }
    true
}

fn dense(ids: Indices, weights: Weights) -> Weights {
    let mut row = [0.; 4];
    for (id, w) in ids.into_iter().zip(weights) {
        row[id as usize] += w;
    }
    row
}

impl Rig {
    pub fn indices(&self, vertex: usize) -> Indices {
        if let Some(ids) = &self.indices {
            return ids[vertex];
        }
        match self.len() {
            1 => [0; 4],
            2 => [0, 1, 0, 0],
            3 => [0, 1, 2, 0],
            _ => [0, 1, 2, 3],
        }
    }

    pub(super) fn import_weights(
        &mut self,
        mut weights: Vec<Weights>,
        indices: Vec<Indices>,
    ) -> Result<(), String> {
        if weights.len() != indices.len() {
            return Err("Mismatched joint indices and weights".into());
        }
        if self.len() > 4 {
            self.indices = Some(Arc::new(indices));
        } else {
            for (row, ids) in weights.iter_mut().zip(indices) {
                if !normalized(row) || !valid_indices(ids, row, self.len()) {
                    return Err("Invalid joint index or weight".into());
                }
                *row = dense(ids, *row);
            }
        }
        self.weights = Arc::new(weights);
        Ok(())
    }

    pub(super) fn validate_skin(&self) -> Result<(), String> {
        let count = self.len();
        match &self.indices {
            Some(ids) if count > 4 && ids.len() == self.weights.len() => {
                if ids
                    .iter()
                    .zip(self.weights.iter())
                    .any(|(&ids, row)| !valid_indices(ids, row, count))
                {
                    return Err("Invalid or repeated joint influence".into());
                }
            }
            None if count <= 4 => {
                if count < 4
                    && self
                        .weights
                        .iter()
                        .any(|row| row[count..].iter().any(|&w| w != 0.))
                {
                    return Err("Weight references a missing joint".into());
                }
            }
            _ => {
                return Err("Skin index layout does not match the skeleton or vertex count".into());
            }
        }
        if !self.weights.iter().all(normalized) {
            return Err("Bone weights must be nonnegative and sum to one".into());
        }
        Ok(())
    }

    pub fn weight(&self, vertex: usize, bone: usize) -> f32 {
        let Some(row) = self.weights.get(vertex) else {
            return 0.;
        };
        if self.indices.is_none() {
            return row.get(bone).copied().unwrap_or(0.);
        }
        self.indices(vertex)
            .into_iter()
            .zip(row)
            .find_map(|(id, &w)| (id as usize == bone && w > 0.).then_some(w))
            .unwrap_or(0.)
    }

    pub fn set_weight(&mut self, vertex: usize, bone: usize, value: f32) -> bool {
        if self.len() < 2
            || bone >= self.len()
            || vertex >= self.weights.len()
            || !(0.0..=1.0).contains(&value)
            || self.weight(vertex, bone) == value
        {
            return false;
        }
        let slots = self.len().min(4);
        let mut row = self.weights[vertex];
        let mut ids = self.indices(vertex);
        let slot = if self.indices.is_none() {
            bone
        } else {
            (0..4)
                .find(|&s| ids[s] as usize == bone && row[s] > 0.)
                .unwrap_or_else(|| (0..4).min_by(|&i, &j| row[i].total_cmp(&row[j])).unwrap())
        };
        ids[slot] = bone as u8;
        row[slot] = 0.;
        let sum = row.iter().sum::<f32>();
        if sum > 0. {
            row = row.map(|w| (w / sum) * (1. - value));
        } else {
            // A rigid vertex can contain repeated zero-weight padding.
            // Allocate distinct slots before redistributing the residual.
            let mut used = 1u64 << bone;
            for s in 0..slots {
                if s == slot {
                    continue;
                }
                if used & (1u64 << ids[s]) != 0 {
                    ids[s] = used.trailing_ones() as u8;
                }
                used |= 1u64 << ids[s];
                row[s] = (1. - value) / (slots - 1) as f32;
            }
        }
        row[slot] = value;
        Arc::make_mut(&mut self.weights)[vertex] = row;
        if let Some(indices) = &mut self.indices
            && indices[vertex] != ids
        {
            Arc::make_mut(indices)[vertex] = ids;
        }
        true
    }

    pub(super) fn transfer_weights(&mut self, index: usize, parent: usize) {
        let count = self.len() - 1;
        let rows = Arc::make_mut(&mut self.weights);
        let mut sparse = self.indices.as_mut().map(Arc::make_mut);
        for (v, row) in rows.iter_mut().enumerate() {
            let mut ids = sparse.as_ref().map_or([0, 1, 2, 3], |ids| ids[v]);
            for id in &mut ids {
                if *id as usize == index {
                    *id = parent as u8;
                } else if *id as usize > index {
                    *id -= 1;
                }
            }
            if count <= 4 {
                *row = dense(ids, *row);
                row[parent] = row[parent].min(1.);
            } else if let Some(indices) = &mut sparse {
                // The removed leaf and its parent may both have weights.
                let mut combined = 0.;
                let mut first = None;
                for (s, w) in row.iter_mut().enumerate() {
                    if ids[s] as usize == parent {
                        first.get_or_insert(s);
                        combined += *w;
                        *w = 0.;
                    }
                }
                if let Some(s) = first {
                    row[s] = combined.min(1.);
                }
                indices[v] = ids;
            }
        }
        if count <= 4 {
            self.indices = None;
        }
    }

    pub(super) fn reweight(&mut self, mesh: &Mesh) {
        let rest = self.fk(&self.rest_pose());
        let radius =
            self.bones.iter().map(|b| b.offset.length()).sum::<f32>() / (4 * self.len()) as f32;
        let segments: Vec<_> = self
            .bones
            .iter()
            .zip(rest)
            .map(|(b, j)| (j.head, b.offset, b.offset.length_squared()))
            .collect();
        let mut sparse = (self.len() > 4).then(|| Vec::with_capacity(mesh.positions.len()));
        let mut weights = Vec::with_capacity(mesh.positions.len());
        for &p in &mesh.positions {
            // Keep the four closest segments. For short chains, preserve
            // bone order exactly so legacy rigs receive identical weights.
            let mut distances = [f32::INFINITY; 4];
            let mut ids = [0; 4];
            for (i, &(head, v, len2)) in segments.iter().enumerate() {
                let t = ((p - head).dot(v) / len2).clamp(0., 1.);
                let d = p.distance_squared(head + t * v) + radius * radius;
                let slot = if i < 4 {
                    i
                } else {
                    let mut far = 0;
                    for s in 1..4 {
                        if distances[s] > distances[far] {
                            far = s;
                        }
                    }
                    if d >= distances[far] {
                        continue;
                    }
                    far
                };
                distances[slot] = d;
                ids[slot] = i as u8;
            }
            let nearest = distances.into_iter().fold(f32::INFINITY, f32::min);
            let row = distances.map(|d| (nearest / d).powi(2));
            let sum = row.iter().sum::<f32>();
            weights.push(row.map(|w| w / sum));
            if let Some(indices) = &mut sparse {
                indices.push(ids);
            }
        }
        self.weights = Arc::new(weights);
        self.indices = sparse.map(Arc::new);
    }
}
