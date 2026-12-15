//! Offline acoustic echo cancellation for aligned 16 kHz call tracks.
//! Re-estimate delay every second: capture clocks drift and buffer sizes change.
const FRAME: usize = 16000;
const TAPS: usize = 96;

fn delay(mic: &[i16], reference: &[i16]) -> Option<isize> {
    let downsample = |samples: &[i16]| {
        samples
            .as_chunks::<4>()
            .0
            .iter()
            .map(|x| x.iter().map(|&v| v as f32).sum::<f32>() * 0.25)
            .collect::<Vec<_>>()
    };
    let a = downsample(mic);
    let b = downsample(reference);
    let mut best = 0.0;
    let mut lag = 0;
    // Allow a small negative offset when the system capture starts later.
    for offset in -80_isize..=400 {
        let start = offset.max(0) as usize;
        let other = (-offset).max(0) as usize;
        let mut xy = 0.0;
        let mut xx = 0.0;
        let mut yy = 0.0;
        for (&x, &y) in a[start..].iter().zip(&b[other..]).step_by(4) {
            xy += x * y;
            xx += x * x;
            yy += y * y;
        }
        let score = xy.abs() / (xx * yy).sqrt().max(1.0);
        if yy > 1e6 && score > best {
            best = score;
            lag = offset * 4;
        }
    }
    (best >= 0.36).then_some(lag)
}

pub(super) fn clean(mic: &mut [i16], reference: &[i16]) -> usize {
    let mut changed = 0;
    for (frame, system) in mic
        .as_chunks_mut::<FRAME>()
        .0
        .iter_mut()
        .zip(reference.as_chunks::<FRAME>().0.iter())
    {
        let Some(lag) = delay(frame, system) else {
            continue;
        };
        let mut weights = [0.0_f32; TAPS];
        let mut residual = Vec::with_capacity(FRAME);
        for (i, &sample) in frame.iter().enumerate() {
            let start = i as isize - lag - 64;
            let Some(input) = system.get(start as usize..(start + TAPS as isize) as usize) else {
                residual.push(sample as f32);
                continue;
            };
            let mut prediction = 0.0;
            let mut power = 1e6;
            for (&w, &x) in weights.iter().zip(input) {
                prediction += w * x as f32;
                power += (x as f32).powi(2);
            }
            let error = sample as f32 - prediction;
            let gain = 0.35 * error / power;
            for (w, &x) in weights.iter_mut().zip(input) {
                *w += gain * x as f32;
            }
            residual.push(error);
        }
        // Keep double-talk and unrelated sound intact when cancellation is weak.
        for (original, filtered) in frame.chunks_mut(800).zip(residual.chunks(800)) {
            let before = original.iter().map(|&v| (v as f32).powi(2)).sum::<f32>();
            let after = filtered.iter().map(|v| v * v).sum::<f32>();
            if after < before * 0.7 {
                changed += original.len();
                for (i, (sample, &v)) in original.iter_mut().zip(filtered).enumerate() {
                    let mix = (i.min(799 - i) as f32 / 32.0).min(1.0);
                    *sample = (*sample as f32 * (1.0 - mix) + v * mix).round() as i16;
                }
            }
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removes_delayed_copy_and_preserves_independent_speech() {
        let mut state = 42u32;
        let mut noise = || {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            (state >> 18) as i16 - 8192
        };
        let system: Vec<_> = (0..FRAME * 2).map(|_| noise()).collect();
        let mut mic: Vec<_> = (0..FRAME * 2).map(|_| noise()).collect();
        for i in 472..FRAME {
            mic[i] = system[i - 472] / 3;
        }
        let original = mic.clone();
        assert!(clean(&mut mic, &system) > FRAME / 2);
        let energy = |x: &[i16]| x.iter().map(|&v| i64::from(v).pow(2)).sum::<i64>();
        assert!(energy(&mic[..FRAME]) < energy(&original[..FRAME]) / 3);
        assert_eq!(mic[FRAME..], original[FRAME..]);
    }
}
