# Presenter tracking preview

## Camera replay

The table compares the previous preview (b01d3fc) and this revision. Both ran the same local CPU MediaPipe WASM model over the same 286 × 162 camera panel extracted from a laptop screen recording at 12 fps. The harness supplied pixels through a memory-backed canvas and a simulated video clock. It ran CameraTracker with injected CPU backends, the presenter tracker and the pen engine. It approximated canvas scaling and board hit testing. It did not exercise browser compositing, camera drivers, automatic first-time pairing or a physical classroom display.

Each segment begins with a simulated selection of the first sole valid hand. In the single-selection run, losing the presenter disables gestures until the next segment. The second run permits another simulated selection after a loss, as in the earlier replay. A match counts a frame accepted by the presenter tracker. These unlabeled counts measure continuity. They cannot establish identity accuracy, handwriting fidelity or user intent. An ink point counts a non-eraser point event, excluding the start of each stroke.

| Input | Revision | Single-selection matches | Matches allowing reselection | Ink points | Page turns with single selection | Median / p95 camera processing |
| --- | --- | ---: | ---: | ---: | --- | --- |
| 642 frames | Previous | 147 | 303 | 15 | none | 55 / 84 ms |
| 642 frames | New | 411 | 433 | 91 | back, forward, back | 54 / 115 ms |
| 432 frames | Previous | 138 | 269 | 9 | none | 54 / 82 ms |
| 432 frames | New | 379 | 379 | 92 | back, forward, back | 54 / 104 ms |

The new runs emitted zero ink events without an accepted observation. The longer run still lost ownership twice with a single selection per segment. The shorter run had zero losses. A near writing stroke lasted about six seconds. The more distant attempt around 44 seconds produced a short segment before detections disappeared. Occasional extra inference raises tail latency. These two replays overlap and were used during development. They are not independent validation samples.

## Separating camera and gesture changes

On the earlier frozen 642-frame detection data, both versions accepted 329 frames with reselection. Ink points rose from 18 to 22. The frozen 432-frame set remained at 180 matches and went from zero to five ink points. The larger gains above require running detection again on the pixels. A separate historical two-hand sequence went from 516 matches with a loss to 644 with one initial selection. The old main comparison counted 646 with automatic reselection. Two provisional observations now verify a returning hand before it can act. The three other historical counts stayed at 935, 479 and 291.

An exploratory 522-frame comparison using the previous gesture engine gave 181 accepted frames with stateless cropped IMAGE inference, 286 with moving VIDEO crops, 366 with full-scene VIDEO, and 369 with a single-hand full-scene model configuration. The single-hand configuration hid rivals and second-hand input. A separate retry graph preserves two-hand visibility in the main scene. Mirroring its scene input and restoring image coordinates, world coordinates and handedness before ownership assignment improved writing in the tested clip. The second detector receives native orientation and an adaptive crop. Both graphs use the same model weights.

A sparse block-matching optical flow experiment found consistent displacements on 231 of 378 consecutive single-hand comparisons. Mean center error on these pairs fell from 1.87 to 1.52 camera-panel pixels. Only 19 of 66 larger movements had reliable flow. Landmark positions supplied the proxy reference. Flow was excluded from pen and ownership decisions. The preview uses measured palm history and open-hand verification for presenter localization. A separate pose network and other hand-model weights have not been benchmarked.

## Local replay

Run the following command from the checkout with a local array of landmark frames or a recording containing a frames array. Optional frame processing times use the ms field. Omit the scenario file to evaluate a single continuous session.

```sh
node --import ./scripts/register-ts.mjs scripts/benchmark-presenter.mjs frames.json scenario.json
```

The local comparison used this scenario with millisecond intervals, normalized paper bounds and zero-based page indices. The two frame sets already contain their respective time samples. The command replays saved landmarks and does not rerun pixel inference.

```json
{
  "paper": {"left": 0.339, "top": 0.35, "right": 0.844, "bottom": 0.97},
  "viewport": {"width": 1918, "height": 974},
  "segments": [
    {"start": 5000, "end": 31000},
    {"start": 41000, "end": 53500},
    {"start": 57000, "end": 64500},
    {"start": 69000, "end": 78500, "pages": {"count": 2, "index": 1}}
  ]
}
```

Keep recordings and raw landmarks outside the repository. Run npm test for the synthetic checks and any available private regression fixtures.
