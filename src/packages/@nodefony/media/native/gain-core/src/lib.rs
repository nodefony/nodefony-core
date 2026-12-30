//! Gain audio — le calcul seul : ni pointeur, ni WebAssembly, ni allocation.
//!
//! Aucune intrinsèque SIMD : le compilateur vectorise la boucle pour la cible
//! WebAssembly. Le même code source est donc celui que `cargo test` éprouve.
#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

/// Applique un gain qui glisse de `from` (exclu) à `to` (atteint au dernier
/// échantillon). Un saut de gain s'entend comme un clic ; un glissement, non.
///
/// Promesses :
/// - traite les `min(input.len(), output.len())` premiers échantillons ;
/// - ne lit ni n'écrit rien d'autre, n'alloue pas, ne panique pas ;
/// - si `from == to`, chaque sortie vaut exactement `entrée * to`.
pub fn ramp(input: &[f32], output: &mut [f32], from: f32, to: f32) {
    let frames = input.len().min(output.len());
    if frames == 0 {
        return;
    }
    let step = (to - from) / frames as f32;
    for (index, (sample, out)) in input.iter().zip(output.iter_mut()).enumerate() {
        let remaining = (frames - 1 - index) as f32;
        *out = *sample * (to - step * remaining);
    }
}

#[cfg(test)]
mod tests {
    use super::ramp;

    #[test]
    fn constant_gain_is_exact() {
        for frames in [1, 3, 4, 127, 128, 129, 1024] {
            let input: Vec<f32> = (0..frames).map(|i| (i as f32 * 0.37).sin()).collect();
            let mut output = vec![0.0; frames];
            ramp(&input, &mut output, 0.3, 0.3);
            for (sample, out) in input.iter().zip(&output) {
                assert_eq!(out.to_bits(), (sample * 0.3).to_bits());
            }
        }
    }

    #[test]
    fn ramp_is_monotonic_and_lands_on_target() {
        let mut output = [0.0; 128];
        ramp(&[1.0; 128], &mut output, 0.0, 1.0);
        assert!(output[0] > 0.0);
        assert!(output.windows(2).all(|pair| pair[0] < pair[1]));
        assert_eq!(output[127], 1.0);
    }

    #[test]
    fn shortest_slice_wins() {
        let mut output = [9.0; 4];
        ramp(&[1.0; 2], &mut output, 1.0, 1.0);
        assert_eq!(output, [1.0, 1.0, 9.0, 9.0]);
        ramp(&[], &mut output, 0.0, 1.0);
        assert_eq!(output, [1.0, 1.0, 9.0, 9.0]);
    }
}
