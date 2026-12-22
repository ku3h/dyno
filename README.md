# Dyno

Polished demo videos of your web app, from a short script.

Dyno opens your site in a headless Chrome, plays the steps you write (click this, type that, scroll), and records it as an MP4 with a smooth cursor and a camera that zooms in on each action. It needs nothing but Node and Chrome.

> Work in progress. Right now it checks your setup and plays a script while capturing every frame:

```bash
node bin/dyno.js doctor
node bin/dyno.js record examples/hello.json
```

## Requirements

- Node 22 or newer
- Google Chrome, Chromium, Edge or Brave

## License

MIT
