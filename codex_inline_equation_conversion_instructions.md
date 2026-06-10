# Codex指示：HTML→PPTX変換で文章中数式をOffice Math化する

## 目的

現在のHTML→PPTX変換では、`.equation-box[data-equation-id]` をブロック数式として処理している。これに加えて、文章中の短い数式を示す `span.inline-equation[data-equation-id]` を処理できるようにする。

HTML本文中の

```html
<span class="inline-equation" data-equation-id="hamiltonian_split_no_alpha">
  H = H<sub>0</sub> + H<sub>1</sub>
</span>
```

を、PPTXでは通常テキストの一部として配置しつつ、その数式部分だけをOffice Mathに置換する。

## 基本方針

- 文字列から数式を自動推定しない。
- `span.inline-equation[data-equation-id]` が付いた要素だけを変換対象にする。
- `data-equation-id` を主キーとして `equation_registry.json` からLaTeXを引く。
- HTML表示文字列との曖昧一致は主経路にしない。
- registryにIDがない場合は、通常テキストとして残し、unresolvedに記録する。
- 周囲の文章は通常テキストのまま維持する。
- 既存の `.equation-box[data-equation-id]` のブロック数式変換を壊さない。

## equation_registry.json の想定形式

```json
{
  "hamiltonian_split_no_alpha": {
    "latex": "H=H_0+H_1",
    "html": "H = H<sub>0</sub> + H<sub>1</sub>",
    "meaning": "Hamiltonian split without alpha",
    "usage": ["inline"],
    "paper_source": "論文PDFの該当箇所"
  },
  "thrfit_error_bound": {
    "latex": "\\mathrm{error}=O(\\alpha^2 t^{k+1})",
    "html": "error = O(α<sup>2</sup>t<sup>k+1</sup>)",
    "meaning": "THRIFTの誤差スケーリング",
    "usage": ["block"],
    "paper_source": "論文PDFの該当箇所"
  }
}
```

`usage` は検証用メタデータとして扱う。`usage` がない既存registryも後方互換として許容する。

## 対象ファイルの想定

主な変更対象：

- `rich_text.ts`
- `generate_pptx.ts`
- `office_math.ts`
- equation registry loader
- validation / visual check script

実際のファイル名が異なる場合は、同じ責務を持つファイルに適用する。

## 1. HTML parser / rich_text.ts

paragraph、li、card内p、text-block内p など、文章要素の子ノードを走査し、通常テキストとinline equationを区別したtoken列に変換する。

推奨型：

```ts
type RichTextToken =
  | { type: "text"; text: string }
  | {
      type: "inline_equation";
      equationId: string;
      html: string;
      latex: string;
      fallbackText: string;
    };
```

処理ルール：

- text node は `text` token にする。
- `<span class="inline-equation" data-equation-id="...">` は `inline_equation` token にする。
- `equationId` が registry に存在する場合、`latex` を付与する。
- registry に存在しない場合、`unresolved_inline_equations` に記録し、HTML表示文字列を `text` token として扱う。
- `<sub>` / `<sup>` を含むHTML表示は `html` フィールドとして保持する。
- fallback用に、HTMLタグを除いた表示テキストも `fallbackText` として持つ。
- inline equation の中にさらに別の inline equation が入っている場合はエラーまたはunresolvedとして記録する。
- `data-equation-id` が空の場合もunresolvedとして記録する。

## 2. generate_pptx.ts

RichTextToken を受け取り、通常テキストとinline equationを同じテキストボックス内に配置する。

処理方針：

- `text` token は通常の text run として追加する。
- `inline_equation` token は一時 marker run として追加する。
- marker は一意にする。
- marker run は必ず単独runにする。
- 1つのrun内に通常テキストとmarkerを混在させない。
- markerの前後の通常テキストを結合してmarkerを消さない。

marker例：

```text
__INLINE_EQ_hamiltonian_split_no_alpha_0001__
```

markerごとに以下の情報を記録する。

```json
{
  "marker": "__INLINE_EQ_hamiltonian_split_no_alpha_0001__",
  "equationId": "hamiltonian_split_no_alpha",
  "latex": "H=H_0+H_1",
  "slideIndex": 2,
  "html": "H = H<sub>0</sub> + H<sub>1</sub>",
  "fallbackText": "H = H0 + H1"
}
```

marker map は、PPTX XML後処理で参照できる形で保持する。JSONファイルに一時出力してもよい。

## 3. office_math.ts

PPTX生成後、pptxをzipとして展開し、各 `ppt/slides/slide*.xml` を走査する。marker run を見つけたら、そのrunだけをOffice Math XMLに置換する。

処理方針：

- markerに対応するlatexを取得する。
- 既存のblock equation変換と同じLaTeX→Office Math変換経路を使う。
- 周囲のテキストrunは変更しない。
- markerが見つからなかった場合は `inline_equation_markers_missing` に記録する。
- 変換できなかった場合は、markerを残さない。fallbackTextに戻し、`inline_equations_unresolved` に記録する。
- block equation の変換処理とは分離し、互いに副作用を出さない。

注意：

- marker文字列が最終PPTX/PDFに残る状態を成功扱いにしない。
- 複数のinline equationが同じ段落にある場合も、それぞれ独立して置換する。
- 同じequationIdが複数回出る場合も、markerは出現ごとに一意にする。

## 4. ブロック数式との区別

- `.equation-box[data-equation-id]` は既存通り block equation として処理する。
- `span.inline-equation[data-equation-id]` は inline equation として処理する。
- `.equation-box` 内に `.inline-equation` が入っている場合は、HTML生成側の誤りとして警告する。
- `.inline-equation` を独立テキストボックスとして扱わない。周囲の文章と同じ段落内で保持する。

## 5. validation / visual check

変換後に以下を確認する。

- inline equation の数が expected と一致しているか。
- marker文字列がPPTX/PDFに残っていないか。
- 周囲の日本語テキストが欠落していないか。
- inline equation の前後で改行が不自然になっていないか。
- block equation の変換に影響していないか。
- PDF化したときに式が見切れていないか。

検証ログ例：

```json
{
  "block_equations_expected": 5,
  "block_equations_converted": 5,
  "block_equations_unresolved": [],
  "inline_equations_expected": 12,
  "inline_equations_converted": 12,
  "inline_equations_unresolved": [],
  "inline_equation_markers_missing": [],
  "inline_equation_markers_left_in_pptx": []
}
```

失敗扱いにする条件：

- markerが1つでもPPTX/PDFに残る。
- registryに存在するinline equationがOffice Math化されない。
- 周囲の通常テキストが欠落する。
- `.equation-box` の既存変換が壊れる。

## 6. 最小テストケース

HTML：

```html
<div class="text-block">
  <p>
    Hamiltonianを
    <span class="inline-equation" data-equation-id="hamiltonian_split_no_alpha">
      H = H<sub>0</sub> + H<sub>1</sub>
    </span>
    と分ける。
  </p>
</div>
```

registry：

```json
{
  "hamiltonian_split_no_alpha": {
    "latex": "H=H_0+H_1",
    "html": "H = H<sub>0</sub> + H<sub>1</sub>",
    "meaning": "Hamiltonian split without alpha",
    "usage": ["inline"]
  }
}
```

期待結果：

- PPTX上で「Hamiltonianを」「と分ける。」は通常テキスト。
- `H=H_0+H_1` の部分だけOffice Math。
- marker文字列は残らない。
- PDF化しても該当箇所が読める。

## 7. 導入順序

1. registry loaderを確認し、`usage` あり・なしの両方を読めるようにする。
2. HTML parserで `.inline-equation` をtoken化する。
3. PPTX生成時にmarker runを入れる。
4. PPTX XML後処理でmarker runをOffice Mathに置換する。
5. validationログを追加する。
6. 最小HTMLで試す。
7. 既存のblock equation変換が壊れていないことを確認する。
8. 1章分のHTMLで試す。
9. 問題なければ全章へ展開する。

## 8. 実装上の禁止事項

- 通常テキスト中の `H = ...` や `O(...)` を自動検出して数式化しない。
- HTML表示文字列だけで曖昧一致して変換しない。
- registryにないIDを推測で補完しない。
- markerを最終PPTXに残さない。
- inline equationを画像化しない。
- 周囲の文章ごとOffice Mathに変換しない。
- block equationの処理とinline equationの処理を混同しない。
