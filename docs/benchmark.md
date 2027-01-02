# Measuring time to a usable action

We asked both paths to “Click the Save note button.” Each received the same [800 × 560 synthetic application frame](../tests/note.jpg). The text path extracted the screen locally with Tesseract and sent the labeled boxes to Chat Completions. The vision path sent the JPEG to Responses. A hit required the first action to be a click inside the button, using a conservative centered hit box. No actual click was delivered.

## One run on December 15, 2026

Five alternating trials per path, with a 30-second timeout. Values are elapsed milliseconds measured from the frame in memory to a validated action. Each text trial includes a fresh OCR process. The endpoint, capacity, routing and model settings can change these numbers substantially.

| Trial | OCR | DeepSeek API | OCR + deepseek-v4.1-flash | gpt-6-luna with pixels |
| --- | ---: | ---: | ---: | ---: |
| 1 | 153 | 1,144 | 1,297 | Timeout at 30,001 |
| 2 | 144 | 332 | 476 | 14,299 |
| 3 | 137 | 458 | 594 | 2,555 |
| 4 | 130 | 368 | 498 | 2,102 |
| 5 | 129 | 874 | 1,004 | 1,558 |
| **Median of hits** | | | **594** | **2,328.5** |
| **Hits** | | | **5/5** | **4/5** |

The text route had a 3.9× lower median time to action on this one labeled button. Independent rounding can shift a row by one millisecond. The comparison includes different input representations, prompts, and API transports. It excludes audio endpointing, screen capture, mouse motion, review and follow-up verification. It cannot predict task success for unlabeled icons, charts, scrolling or an entire application. This is a small engineering check, independent of OpenAI's Skydive benchmarks.

## Reproduce

Configure a compatible proxy that serves both named models, install Tesseract with English data and run the following from the checkout. Five rounds make ten billable API calls. The image is a repository fixture. The script never captures the desktop.

```sh
SKYDIVE_TEST_MODEL=1 node scripts/benchmark.mjs 5
```

The tested DeepSeek deployment rejected direct image prompts over both endpoints with HTTP 400. Its Chat Completions error specified a maximum of zero images. Other deployments may differ. To measure the stages in the desktop app, use `SKYDIVE_TIMINGS=1 npm start`. The stage log contains action names and milliseconds.
