/**
 * FS-IDENTITY-FIX-01 · 编译期约束（不执行，只被 `tsc` 检查）
 *
 * 为什么单独一个文件而不是写在套件里：套件是**运行时**证据，`@ts-expect-error`
 * 是**编译期**证据。两者混在一起，很容易出现"运行时全绿就被当成类型也安全了"。
 * 这个文件不进 `tests/run-all.ts`（它只装 `*.test.ts`），只由
 * `npm run typecheck` / `npm run typecheck:apps` 覆盖。
 *
 * 判别力来自 `@ts-expect-error` 的语义：**注解下面那一行必须报错**。
 * 所以一旦有人把 `encodeExactIdentity` 的参数放宽成 `bigint | number`，
 * 这里会报"未使用的 @ts-expect-error"，`tsc` 直接失败——不需要任何人记得来改测试。
 */
import {
  assertUsableIdentity,
  encodeExactIdentity,
  matchRecord,
  parseStoredIdentity,
} from '../../packages/storage/exact-identity.ts';
import type { ExactEntryIdentity, ParsedIdentity, RecordMatch } from '../../packages/storage/exact-identity.ts';

/* ---------------- 正向：正确用法必须能通过 ---------------- */

const good: ExactEntryIdentity = { dev: 1n, ino: 2n };
const encoded: string = encodeExactIdentity(good);
const parsed: ParsedIdentity = parseStoredIdentity(encoded);
const matched: RecordMatch = matchRecord(parsed, good);
assertUsableIdentity(good);

/* ---------------- 反向：number 不得进入精确入口 ---------------- */

// @ts-expect-error dev 是 number，不是 bigint
encodeExactIdentity({ dev: 1, ino: 2n });

// @ts-expect-error ino 是 number，不是 bigint
encodeExactIdentity({ dev: 1n, ino: 2 });

// @ts-expect-error 两个都是 number
encodeExactIdentity({ dev: 1, ino: 2 });

// @ts-expect-error 缺 ino
encodeExactIdentity({ dev: 1n });

// @ts-expect-error 字符串不是 bigint
encodeExactIdentity({ dev: '1', ino: 2n });

// @ts-expect-error 当前身份同样必须是 bigint
matchRecord(parsed, { dev: 1, ino: 2 });

// @ts-expect-error assertUsableIdentity 不接受 number
assertUsableIdentity({ dev: 1, ino: 2 });

// @ts-expect-error 未窄化的 ParsedIdentity 不能直接当"当前身份"用（invalid 分支没有 dev/ino）
encodeExactIdentity(parsed);

/* ---------------- 反向：ParsedIdentity 必须先窄化 ---------------- */

// @ts-expect-error ParsedIdentity 是联合类型，invalid 分支没有 dev
const directDev: bigint = parsed.dev;

/* ---------------- 防止"只声明不用"被 noUnused 判死 ---------------- */

export const __typecheckOnly = { encoded, matched, directDev };
