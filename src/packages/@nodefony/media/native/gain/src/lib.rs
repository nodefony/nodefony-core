//! Couche WebAssembly du gain : le contrat décrit dans `native/README.md`.
//!
//! Toute la mémoire est réservée d'avance (statique) : rien n'est alloué, donc
//! la mémoire ne grandit jamais et les vues prises par JavaScript restent valides.
#![cfg_attr(target_arch = "wasm32", no_std)]

use core::cell::UnsafeCell;

const ABI_VERSION: u32 = 1;
const MAX_CHANNELS: usize = 8;
const MAX_FRAMES: usize = 4096;
const PARAM_GAIN: u32 = 0;

type Planes = [[f32; MAX_FRAMES]; MAX_CHANNELS];

struct State {
    input: Planes,
    output: Planes,
    channels: usize,
    current: f32,
    target: f32,
}

struct Shared(UnsafeCell<State>);

// SAFETY: une instance WebAssembly sans mémoire partagée n'a qu'un fil.
unsafe impl Sync for Shared {}

static SHARED: Shared = Shared(UnsafeCell::new(State {
    input: [[0.0; MAX_FRAMES]; MAX_CHANNELS],
    output: [[0.0; MAX_FRAMES]; MAX_CHANNELS],
    channels: 0,
    current: 0.0,
    target: 0.0,
}));

fn with_state<T>(run: impl FnOnce(&mut State) -> T) -> T {
    // SAFETY: un seul fil, et aucune fonction exportée n'en appelle une autre :
    // l'emprunt est toujours unique.
    run(unsafe { &mut *SHARED.0.get() })
}

#[unsafe(no_mangle)]
pub extern "C" fn abi_version() -> u32 {
    ABI_VERSION
}

/// Rend 0 si le noyau accepte ce format, 1 sinon.
#[unsafe(no_mangle)]
pub extern "C" fn init(channels: u32, max_frames: u32) -> u32 {
    let channels = channels as usize;
    if channels == 0 || channels > MAX_CHANNELS || max_frames as usize > MAX_FRAMES {
        return 1;
    }
    with_state(|state| {
        state.channels = channels;
        state.current = 1.0;
        state.target = 1.0;
    });
    0
}

/// Adresse du canal en entrée ; 0 si le canal n'existe pas.
#[unsafe(no_mangle)]
pub extern "C" fn input_ptr(channel: u32) -> *const f32 {
    with_state(|state| plane(&state.input, channel))
}

/// Adresse du canal en sortie ; 0 si le canal n'existe pas.
#[unsafe(no_mangle)]
pub extern "C" fn output_ptr(channel: u32) -> *const f32 {
    with_state(|state| plane(&state.output, channel))
}

fn plane(planes: &Planes, channel: u32) -> *const f32 {
    planes
        .get(channel as usize)
        .map_or(core::ptr::null(), |samples| samples.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn set_parameter(index: u32, value: f32) {
    if index == PARAM_GAIN {
        with_state(|state| state.target = value);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn process(frames: u32) {
    let frames = (frames as usize).min(MAX_FRAMES);
    with_state(|state| {
        let planes = state.input.iter().zip(state.output.iter_mut());
        for (input, output) in planes.take(state.channels) {
            if let (Some(input), Some(output)) = (input.get(..frames), output.get_mut(..frames)) {
                gain_core::ramp(input, output, state.current, state.target);
            }
        }
        state.current = state.target;
    });
}

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
