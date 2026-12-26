# Demo video generator

This tool draws the 90-second Passport 402 demo video (`docs/demo.mp4`) as animated frames with Pillow and encodes them with ffmpeg (through `imageio-ffmpeg`). It makes no network calls.

The on-screen values (invoice, transaction hashes, fees, latencies) are the recorded values from the 2026-12-25 dashboard endpoint selector run and the live paid endpoint calls in [`docs/evidence.md`](../../docs/evidence.md). To update the video, edit the `DATA` dict and the numbers in `make_video.py`, then render again.

## Run

```bash
pip install -r tools/demo-video/requirements.txt
python tools/demo-video/make_video.py all
cp data/video/demo.mp4 docs/demo.mp4
```

Output goes to `data/video/` by default (gitignored). Set `VIDEO_OUT_DIR` to change it. The script expects the DejaVu Sans fonts in `~/.fonts` (DejaVuSans-Bold, DejaVuSansMono, DejaVuSansMono-Bold) and Liberation Sans (LiberationSans-Bold, LiberationSans-Regular); adjust `FONT_FILES` and `FONT_DIR` for another machine.

## Layout

- 1920x1080, 30 fps, H.264, no audio, on-screen captions.
- 9 scenes, 90.0 s total: title, hosted flow, dashboard run with the **Paid endpoint** selector (opens the menu, picks `latest-ledger`, wait cut, result, cooldown, recent calls), three live paid endpoints, receipt, explorers, `passport-fetch` CLI, duplicate `pay()` check, end card.
