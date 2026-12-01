# pstack と自作ハーネスの比較・整理

調査日: 2026-12-01。結論は **ランタイムを捨てて pstack に置き換えるのではなく、不要な常時処理を削り、pstack の有用な工程をオンデマンドで取り込む**。

## 比較対象と証拠

- 一次資料: [Cursor 公式 pstack](https://github.com/cursor/plugins/tree/43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9/pstack)。コミット `43fc4fd50d73f4f32cca95cf8563a4c7b24b80c9`、manifest の版 `0.15.50`。README、manifest、agents、59 個の SKILL.md、22 playbook、worker 指示と関連資料を比較対象とした。
- 自作側の基準: dotfiles の `3883303e73009633ab970f3ad6b93f340b432574`。Pi の依存は `package.json` の 1.6.0。未コミット変更のある元 checkout は変更せず、隔離 worktree で作業。
- 公開資料は `zsh -c 'gh …'` 経由で取得。フォークの宣伝や README の主張を性能の証明とは扱わない。取得した upstream スクリプトは実行していない。
- ローカルの実行経路: `pi/extensions/pi-harness/index.ts`、`features/hook-bridge/registry.ts`、Claude/Codex の hook 設定とシェル実装、skill 配布定義、対応するテスト。

## 根本的な違い

| 観点       | pstack                                                                                      | 自作ハーネス                                                       | 判断                                                  |
| ---------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------- |
| 主な責務   | タスク別の工程・原則を記述する skill/plugin                                                 | Pi 拡張、CLI 連携、安全境界、非同期実行、状態管理                  | レイヤーが違う。競合製品として機能数を比べない        |
| 実行基盤   | Cursor の Task、cloud agent、モデル指定、周辺 plugin を利用。Claude 向け生成 adapter もある | Pi/subagent/workflow、Codex wrapper、ローカル worktree             | 自作実行基盤に工程を適応させる                        |
| 設計       | 型・所有者・呼び出し側を実装前に定める                                                      | lifecycle とモデル編成の規定が中心。技術的な受入条件はタスク依存   | 補強する                                              |
| 検証       | 再現、real-surface、baseline、反証、測定、モデル検証                                        | テスト・互換性・権限の検証は充実。ただし編集直後の品質 hook は粗い | 前者の手法を取り込み、後者の粗い自動処理を削除        |
| 並列化     | arena/swarm、独立した成果物と親の判定                                                       | 既に分離 worktree、writeScope、非同期通知、子プロセス抑制がある    | 別の orchestrator は追加しない                        |
| 状態・再開 | transcript、decision log、pickup/pause                                                      | bit issue、structured memory、session skills                       | 既存の保存先を再利用                                  |
| 安全性     | 基本的にプロンプトとホスト機能に依存                                                        | permission policy、OS sandbox、trust、監査、history guard          | 安全境界は維持。pstack に無いことは削除根拠にならない |
| 維持コスト | 多数の skill と相互参照、モデル名・Cursor 機能への依存                                      | 拡張・SDK 互換性・各ホスト向け adapter の保守                      | skill は圧縮移植。runtime の削減は契約と実測に基づく  |

pstack が「新しいから速い」という証拠はない。README 自身も LOC や単純な throughput 最大化ではなく、検証できる少量のコードを目標にしている。

## 実施した削除

### 編集ごとの全プロジェクト format

旧 `claude/.claude/hooks/post_tool_use/coding_cycle.sh` は `.js/.ts` の編集から最寄りの `package.json` を探し、`bun run format` を同期実行した。この repository の format は `prettier --write .`。Codex adapter にも同種の処理があり、Pi の default registry からも起動していた。

問題は「formatter が古い」ことではない。

- 1 ファイルの編集が担当外を含む全体書き換えになる。
- 連続する中間編集ごとに同じ処理が走る。
- 共有 checkout の disjoint writeScope を、hook の副作用が破り得る。
- 実行結果の後から別経路で変更され、エージェントが見た差分と実体がずれる。

Claude/Codex の PostToolUse 登録、Pi の default 登録、4 本の品質スクリプトと専用テストを整理した。format 専用で他に呼び出しのない Codex trust helper と配布定義も削除した。汎用 bridge の trust/target trust、結果追記、child profile の契約テストは fixture を使って維持した。

代替は **まとまった変更単位の完了後に、担当ファイルの format と必要な検証を明示実行**。全体 format が必要なら並列 writer の終了後に行う。品質の自動検査をすべて不要と判断したわけではない。

### 正規表現による型安全性チェック

旧 hook に次の入力を与えると、型アサーションではない文字列だけで `decision: block` を返した。

```json
{
  "tool_input": {
    "file_path": "example.ts",
    "content": "const message = \"as any\";"
  }
}
```

これは実行して確認した誤検出。さらに旧 Claude hook は `new_string` を読む一方で Pi の native edit payload は `edits[].newText` であり、編集経路によって検査範囲も一致しない。構文を理解しない hook をコンパイラ相当と扱わない。

代替は project の parser-aware lint と型検査。ここでは既に `.oxlintrc.json` に `typescript/no-explicit-any` がある。ただし compiler/lint が旧 regex の全パターンを同じ強さで拒否するとは主張しない。他 project のルールまで新たに強制する変更ではない。

### 起動・分離の説明と実装の不一致

`codex-stage.sh` の `acquire_write_lock` は Git worktree 単位で write-mode を排他し、競合時は exit 16。一方、旧 start-work のテンプレートは「lock しない」と説明し、同じ checkout の別 subdirectory へ並列 runner を起動していた。Pi テンプレートには `--dir` が sandbox の書き込み root になるとの記述もあったが、実際は full access の cwd 指定である。

wrapper の保護を削って文書に合わせるのではなく、Claude/Pi の例を同一 worktree では直列、並列化する場合は別 worktree とするよう修正した。disjoint writeScope は必要だが、OS の filesystem confinement とは区別する。Pi の prompt の渡し方も、入力の長さによらず現行 reviewer が要求する controlled temporary root 直下の private file に合わせた。

Pi の task `cwd` は workflow root 内に限られる。事前作成した承認済みの兄弟 worktree を runner に割り当てる時は、task `cwd` を省き、trusted wrapper のリテラル絶対パス `--dir` と disjoint absolute `writeScope` で対象を指定する。各 worktree の差分は別々にレビューする。validator や wrapper の保護を緩める変更はしていない。

### レビュー例の不要なモデル起動

旧 Claude Template A は3 reviewer の後に集約専用の `agent()` を、Template B は裁定専用の `agent()` を起動していた。親の責務を別の子へ渡すだけなので、その2呼び出しを削除した。Claude/Pi ともレビュー例は1回を基本にし、異なる重大リスクがある時だけ追加 lens を選ぶ。実際の性能改善率は未測定だが、例に従う場合の起動数は減る。

## 移植したもの

`claude/.claude/skills/engineering/` を単一の共通ソースとした。Claude は既存 skills 配布、Codex は `~/.agents/skills` の selective 配布、Pi は `~/.pi/agent/skills/engineering` の明示的な child link。Pi の shared skills 全体の除外は解除しない。MIT attribution を同梱した。

入口は短い `SKILL.md`、詳細は investigation/build/measurement/verification の4参照。24 原則を別々の必読ファイルとして増やさず、判断・所有権・検証・削減の規則に統合した。これらは指示であり、強制力のある runtime gate ではない。

### 全 skill 群の扱い

以下の表は固定した upstream の59 skillを群ごとに網羅する。「適応」は方法を取り入れた意味であり、同名 slash command や Cursor の機能を実装した意味ではない。

| upstream skill                                                       | 扱い                       | 自作側の行き先・制約                                                                                      |
| -------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------- |
| poteto-mode, poteto-help                                             | 適応                       | engineering の入口と task routing。22 playbook を常時ロードしない                                         |
| architect                                                            | 採用                       | build 前の型・呼び出し・所有者設計                                                                        |
| arena, swarm                                                         | 適応                       | 既存 workflow と隔離/writeScope を使用。目的のある比較・独立作業だけを委譲                                |
| interrogate, blast-radius                                            | 適応                       | verification。親が重要な再現を再実行。未実行の重大な安全懸念は消さない                                    |
| tdd                                                                  | 採用                       | 安価で妥当な局所再現がある場合の failing-before / passing-after                                           |
| benchmark-checklist                                                  | 採用                       | measurement。仕事量・エラー・律速・交互測定・end-to-end の確認                                            |
| how, why                                                             | 採用                       | investigation。実装の説明と記録に基づく動機を分離                                                         |
| figure-it-out                                                        | 適応                       | done predicate、リスク順序、仮説・検証単位。別の task store は作らない                                    |
| show-me-your-work                                                    | 適応                       | 既存 bit issue に重要判断と証拠の参照。TSV と追加 judge を常時必須にしない                                |
| create-verification-skill, maintain-verification-skill               | 方法を採用                 | verification。project 固有の launch/drive/evidence/cleanup、feature map、実行・drift 検査                 |
| create-formal-verification-skill, maintain-formal-verification-skill | 方法を採用、個別実装は保留 | verification。property、bounds、実装対応、sensitivity、sync revision。今回は model/proof は作成していない |
| statechart                                                           | renderer の導入は保留      | TLA+/Lean と renderer は対象 property がある時に評価。図だけを証明としない                                |
| correct, reflect                                                     | 適応                       | 繰り返す失敗を構造・型・lint・テストに変換。既存 skill と structured memory を再利用                      |
| recall                                                               | 既存で対応                 | restoring-session、bit issue、project-memory。無関係な chat を横断検索しない                              |
| in-your-own-words, sharpen, reframe                                  | 方法を適応                 | 目標・曖昧さ・反証可能な問いの明示。全タスクで前置き・質問を増やさない                                    |
| unslop, bro, technical-writing                                       | 適応                       | 具体的・短い報告、証拠と判断の分離。複数の prose pass を必須にしない                                      |
| no-comments                                                          | 既存方針を維持             | グローバル comment policy がある。専用の演出付き reviewer は追加しない                                    |
| typescript-best-practices                                            | 原則を適応                 | ドメイン型、境界 parse、単一 schema。既存 lint/compiler と併用                                            |
| automate-me                                                          | 既存 skill の改善に適応    | 利用実績から入口・説明を改善。独立した mode generator は導入しない                                        |
| ketchup, teach                                                       | 方法を適応                 | plain-language の catch-up、決定事項、必要な図。常時 routing にはしない                                   |
| ketchup-video, make-bot-ui                                           | 今回は見送り               | 動画生成や webhook UI は coding loop のボトルネックに対する根拠なし                                       |
| setup-pstack                                                         | 置換しない                 | ホスト既存のモデル設定と Codex wrapper を維持。Cursor model slug/config は導入しない                      |
| principle-\* 24個                                                    | 統合して採用               | 下表。24ファイルの反復読み込みや原則名の列挙は要求しない                                                  |

### 24原則の対応

| 原則                                                                        | 反映先                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| laziness-protocol, subtract-before-you-add, minimize-reader-load            | SKILL / build の削除優先と構造変更の費用対効果                 |
| foundational-thinking, redesign-from-first-principles, model-the-domain     | SKILL の状態・所有者・表現の先行決定                           |
| attack-the-premise, fix-root-causes                                         | SKILL / build の前提再検証と根本原因                           |
| outcome-oriented-execution, experience-first                                | 最小の有用な成果物と user-visible な受入条件                   |
| exhaust-the-design-space, build-the-lever                                   | 判断が必要な時の小さな比較 probe と再実行できる検証            |
| boundary-discipline, type-system-discipline                                 | 境界で parse、単一 schema、型による不正状態の排除              |
| make-operations-idempotent, separate-before-serializing-shared-state        | 再実行可能性、独立 writer と既存 worktree/writeScope           |
| migrate-callers-then-delete-legacy-apis                                     | build の全内部 caller 移行と旧経路削除。外部契約は例外を明示   |
| prove-it-works, sequence-verifiable-units, test-behavior-not-implementation | 実物・小さい検証単位・振る舞いテスト                           |
| explain-the-number                                                          | measurement 全体                                               |
| guard-the-context-window, never-block-on-the-human                          | 必要な委譲、短い結果、技術的な分岐は調査。ただし認可境界は維持 |
| encode-lessons-in-structure                                                 | 再発防止は指示追加より構造・型・lint・テスト                   |

### 22 playbook の対応

- investigation → investigation。
- bug-fix / feature / refactoring / prototype → build。
- perf-issue / hillclimb / runtime-forensics / trace-forensics / eval → measurement。
- visual-parity → verification。今回 screenshot 比較は行っていない。
- authoring-a-skill → build と既存 empirical-prompt-tuning。
- multi-phase-plan / autonomous-run → build と既存 task/checkpoint。自動 commit は禁止のまま。
- session-pickup / pause-safely → 既存 session skills。未検証の自己申告を真実扱いしない。
- babysit / shipping / autopilot-full / autopilot-stack / opening-a-pr → 既存 create-pr・認可・非同期実行を維持。変更後の再検証と依存順序の方法だけ適応。無断 PR/merge の自動化は導入しない。
- worktree-cleanup → 既存の明示承認付き removal のまま。force removal や機械内 cache の包括削除は導入しない。

## 事前の計画書を要求する運用も廃止

追加確認で、旧 start-work が最新の計画ファイル探索と親 issue への全文転記、write-session がその同期、restoring-session が親の Plan section を前提にしていた。これは runtime の必須機能ではなく、skill が作っていた運用負担だった。

Claude/Pi の開始・保存・再開 skill と例を、単独の task issue で現在の所有範囲・実績・検証結果を扱う形に整理した。事前の計画書、plan mode、計画用親 issue、将来工程の全件列挙、最新ファイル探索、file/issue 間の同期は要求しない。Codex と共通 engineering の案内も合わせた。長い計画書を別の issue に移す代替運用にはしない。

既存の親付き issue は明示リンクから必要な状態だけ読み、親のない task は正常に再開する。native task の再作成・再採番・再リンクも既定では不要とし、既存の互換 id と不変の bit issue id を保持する。完了前に実際の検証結果を記録し、対象 issue の閉鎖状態を読み直す。Pi の完了 tool が参照するのはセッション自体の cwd なので、別 worktree での Bash 実行だけを根拠にその tool を使わない。既存 hook の曖昧な id 対応や非同期実行を手動閉鎖と競合させず、必要なら不変 issue id への直接操作を使う。scope 追加後の再照合、legacy 形式の保存・再開、秘匿識別子の除外と認可も維持する。関連95テスト、native agent 同期検査と lint は成功。これは skill の実行品質を保証する A/B eval ではない。

過去の計画ファイルや issue は削除しない。ホストに組み込まれた native plan mode や実行用 workflow JSON の機能を撤去したのでもない。通常作業をそれらの計画書作成・承認待ちに誘導しない方針への変更である。

## 残すもの、まだ削れないもの

| 項目                                        | 現状と判断                                                                                                   | 次の検証条件                                                                             |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| permission policy / sandbox / audit / trust | 異なる境界を守る。pstack の prose では代替できない                                                           | 権限・秘匿性の同等性を示せない削減はしない                                               |
| SDK 互換性検査と updater rollback           | API/CLI drift や global install 破損への対策。大きいことだけで削らない                                       | 通常利用の律速なのか、保守コストが削減可能かを別測定                                     |
| Hearth graph / read backend                 | 調査・依存関係用途がある。Bash より常に速いとはしない                                                        | 実タスクで効果を測り、index が不要な用途で強制しない                                     |
| child-runs の concurrency 32                | 定数は確認。最適性は未測定                                                                                   | 完了率、queue、rate limit、料金を実 workload で比較してから変更                          |
| Codex relay と各ホスト adapter              | native Codex は nesting を避ける契約あり。Pi/Claude の wrapper は認証・history guard と worktree lock を持つ | 文書の誤りは修正。保護を削る直接起動案は別評価                                           |
| start-work の issue/worktree 手順           | 非 trivial write の競合回避という役割がある                                                                  | read-only への不要適用は engineering 側で避ける。書き込み所有権を失う一括簡略化はしない  |
| Pi の advisory codex-stage-guard            | structured plan validator と一部重複する shell 起動を確認                                                    | 今回は維持。補完前 plan、opt-out、認証失敗の挙動を再現し、同等性を検証してから削除を判断 |
| 複数 reviewer / competing PoC               | 現状は任意に使う machinery                                                                                   | 機械的変更への常時適用を避ける。レビューの独立性と検出成果で判断                         |

公開 upstream の「便利そうな機能」をすべて常設すると、排除したい複雑性を再び増やす。方法の採用、実行基盤の再利用、個別需要まで保留する統合を区別した。

## 検証と限界

変更前の focused run は54 pass / 2 fail。失敗は両ホストに既に存在した rex `SessionStart` を、テストが「存在しない」と期待していたもの。hook を消して辻褄を合わせず、実際の lifecycle 設定へ期待を修正した。

追加検証は以下を対象とする。

- default bridge に古い品質 script が存在しても編集後に呼ばれず、format marker も feedback も生じないこと。
- 汎用 hook の trust/target trust、feedback の付加、child profile と permission preflight が維持されること。
- 一時 HOME に実際の symlink manager で3ホストの skill を配布し、同じ本文・参照が読め、親 directory とローカル設定・無関係な sibling が維持されること。
- lint、shell lint、型検査、schema/rule/import gate、Pi の実 CLI 互換性 smoke とテスト。

### 実行結果

| 検証                                                    | 結果                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------ |
| 変更と workflow plan に関係する focused tests           | 125 pass / 0 fail                                                  |
| 通常環境の全体テスト                                    | 2053 pass / 2 fail、109 files、5 snapshots                         |
| lint / shell lint / tsc                                 | 成功。lint の既存警告は残る                                        |
| check:codex-agents / check:codex-rules                  | 成功                                                               |
| check:pi-imports / check:pi-schemas / check:pi-baseline | 成功                                                               |
| check:pi-compat                                         | global Pi 1.6.0、実 CLI の隔離 RPC smoke を含め成功                |
| check:pi-rules                                          | 既存の Claude ローカル Bash 許可1件に対応定義がなく失敗            |
| Codex による独立レビュー                                | 削除・配布・安全境界を確認。指摘された runner/transport 文書を修正 |
| 追加レビュー後の cwd/skill/template 関連テスト          | 111 pass / 0 fail。native agent 同期検査も成功                     |
| 4つの skill routing シナリオ                            | 静的レビューのみ。実行 eval ではない                               |

全体テストの2失敗は `tests/config/pi-system-prompt.test.ts` の旧文言期待。現在の Bash-first 方針と一致していない。`git show HEAD:<path>` で元の test、SYSTEM、config とその型定義だけを一時 directory に取り出して実行しても、同じ3 pass / 2 fail になった。permission-rule checker も HEAD の source/settings/rules から同一の失敗を再現した。この変更で安全ルールを拡張したり、テストを削って緑にすることはしていない。

Pi の effect sandbox 内での最初の全体 run は2000 pass / 1 skip / 54 fail。Git の1Password signing socket、loopback binding 等の環境制約が含まれたため、その値を通常環境の検証結果とは扱わない。親が sandbox 外で `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false bun test` として再実行した結果が上表。署名無効化はテスト用の当該プロセスと子に限定し、global Git config や実コミットの設定は変更していない。

skill の静的レビューは coding throughput の A/B eval ではない。今回、実装タスクの成功率・費用・end-to-end 時間、Cursor の実行性能、formal verification の実動作は測定していない。改善率は未確定。実環境への install と元 checkout への merge は行わない。commit/push/PR は検証結果と既存失敗を明記し、利用者の作成先承認を得た上で行う。
