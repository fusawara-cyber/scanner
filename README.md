# スキャナーアプリ

ブラウザだけで動く、本・書類・レシートのスキャナーです。撮影した画像と文字認識は端末の中で処理し、ページはそのブラウザの中に保存します。

- 自動・フットペダル・声・手拍子・タップ・一定時間ごとの撮影
- 見開き分割、湾曲補正、指の消去、傾き・向きの補正、裏写り除去
- ページ番号の抜けと重複の確認
- 検索できるPDF、Word、Excel、テキスト、JPEGでの保存

## 公開のしかた（GitHub Pages）

Settings → Pages → Source を「Deploy from a branch」、Branch を「main」「/ (root)」にして Save を押します。数分後に `https://<ユーザー名>.github.io/<リポジトリ名>/` で開けます。カメラは https のページでだけ使えます。

## 注意

- 声の合図を使うと、音声がブラウザの提供元へ送られることがあります。
- 文字認識などの部品は cdn.jsdelivr.net から、書体は Google Fonts から読み込みます。

- 日本語の文字認識は、国立国会図書館のモデル（`reader/`）を端末の中で動かします。初回だけ約42MBを読み込み、以後は端末に保存したものを使います。動かせない端末と英語の文書では Tesseract.js を使います。

日本語の文字認識: 国立国会図書館「[NDLOCR-Lite](https://github.com/ndl-lab/ndlocr-lite)」の文字列認識モデルを変換して使用（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)）。詳細は `reader/NOTICE.txt`。

使っている部品: ONNX Runtime Web、Tesseract.js、pdf.js、JSZip、ZXing（それぞれのライセンスに従います）
