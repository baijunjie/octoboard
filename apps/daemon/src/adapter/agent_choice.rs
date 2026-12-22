//! What an agent described for another agent is to run on, as each consumer of such definitions
//! chooses it from its own models.

/// The reasoning efforts agents are written with, from the lowest up, whichever model takes them.
const EFFORTS: [&str; 8] = [
    "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];

/// What an agent is to run on.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Chosen {
    /// `None` for the model of whoever starts it.
    pub model: Option<String>,
    /// `None` for the effort of whoever starts it.
    pub effort: Option<String>,
    /// The model it asks for, where none could be matched to it.
    pub unmatched: Option<String>,
}

/// The one of `taken` that is nearest to `wanted`, the lower of two as near; `None` where `wanted` is
/// no known effort, or none of `taken` is.
pub(super) fn nearest_effort<'a>(
    taken: impl IntoIterator<Item = &'a str>,
    wanted: &str,
) -> Option<String> {
    let rank = |effort: &str| EFFORTS.iter().position(|known| *known == effort);
    let wanted = rank(wanted)?;
    taken
        .into_iter()
        .filter_map(|effort| Some((rank(effort)?, effort)))
        .min_by_key(|(rank, _)| (rank.abs_diff(wanted), *rank))
        .map(|(_, effort)| effort.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_nearest_effort_is_the_lower_of_two_as_near() {
        let nearest = |taken: &[&str], wanted| nearest_effort(taken.iter().copied(), wanted);
        assert_eq!(nearest(&["low", "high"], "medium").as_deref(), Some("low"));
        assert_eq!(nearest(&["low", "xhigh"], "max").as_deref(), Some("xhigh"));
        assert_eq!(nearest(&["high"], "high").as_deref(), Some("high"));
        assert_eq!(nearest(&["high"], "soon"), None);
        assert_eq!(nearest(&["soon"], "high"), None);
        assert_eq!(nearest(&[], "high"), None);
    }
}
