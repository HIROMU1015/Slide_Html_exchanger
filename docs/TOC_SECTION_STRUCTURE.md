# TOC Section Structure

The physical chapter folders and existing slide `data-chapter` values remain unchanged.
For table-of-contents and chapter-divider slides only, show the seminar as five major sections.

## Display Mapping

| Major | Physical chapters | Display title | Subtitle lines |
| --- | --- | --- | --- |
| 01 | ch00 if present, ch01 | ハミルトニアンシミュレーション | 時間発展の回路化<br>H0を誤差源から外す問い |
| 02 | ch02, ch03 | 通常Trotterと相互作用描像 | 直接分割で生じる誤差源<br>H0を外へ出す厳密な書き換え |
| 03 | ch04, ch05 | THRIFTの導出と実装可能性 | 時間順序つき摂動発展のPF近似<br>Uapxの形と実装上の意味 |
| 04 | ch06, ch07 | THRIFTの高次化と理論的拡張 | Higher-order THRIFTとα2構造<br>Magnus / Fer-THRIFT |
| 05 | ch08, ch09 | 数値評価とまとめ | モデル別の結果と有利な条件<br>限界と貢献 |

## Usage

- Use `data-template="toc"` for a full table-of-contents slide.
- Use `data-template="toc-divider"` for a divider slide.
- On divider slides, set `data-active="true"` on the `.number-card` for the next major section.
- Do not move, merge, or rename the physical `ch01` to `ch09` folders.
- Do not change existing source slide order or existing `data-chapter` values.
