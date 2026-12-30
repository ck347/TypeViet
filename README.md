# Vietnamese Pinyin-Style IME

A local prototype for typing Vietnamese without diacritics and decoding it into accented Vietnamese using sentence context. It includes a browser playground, a command-line interface, and Telex candidate forcing.

## Requirements

- Node.js 20 or later
- npm (included with Node.js)

The project has no external npm dependencies. A prebuilt language model is included, so you can run the app without downloading training data.

## Install and run locally

From the project directory:

```sh
npm install
npm start
```

Open [http://127.0.0.1:3456](http://127.0.0.1:3456) in your browser. The server binds to `127.0.0.1` on port `3456` by default. You can override these with the `HOST` and `PORT` environment variables.

## Other commands

```sh
npm test          # Run the test suite
npm run bench     # Run the built-in decoder benchmark
node src/cli.js   # Start the interactive command-line decoder
```

To retrain the language model from corpora in `data/corpus/`, run:

```sh
npm run train
```

Training requires the corpus files to be present locally; it writes the generated model to `src/data/ngram-model.json`.
