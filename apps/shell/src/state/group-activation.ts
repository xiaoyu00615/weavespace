/**
 * "绑定响应回来时，这一格该不该切到这个实例"——纯判定（UI-F03-B4-R3 / D·E 项）。
 *
 * 为什么单独抽成一个模块：这条判定原先写在 `DocumentActionsContext.tsx` 的闭包里，
 * 而 `.tsx` 不能被 `node:test` import（没有 JSX 变换），于是"迟到的响应不许抢焦点"
 * 这条契约只能靠读源码来守。变异验证 M8 把它改成恒 `true` 时**没有用例咬住**——
 * 这正是"判定留在组件里"的代价。
 *
 * 抽出来之后它有五个可以逐个钉住的分支：
 * 1. 组不存在（被并发删掉）→ 不激活；
 * 2. 组已经不在可见布局里（被收起成休眠组）→ 不激活，否则收起的那格会自己蹦回来；
 * 3. 组里当前没有活动实例 → 激活（这一格是空的，没人跟它抢）；
 * 4. 组里当前活动实例**就是**这次要绑的实例 → 激活（幂等，重复打开同格同文档）；
 * 5. 组里当前活动实例是别的 → **不激活**：请求在途期间用户在这一格换过文档，
 *    迟到的那份不许把前台顶回去。
 *
 * 判定只读入参、不读全局状态：响应回来那一刻再求值（闭包），而不是发起时。
 */
import type { ViewGroupState } from './workspace-view-groups.ts';

export interface ActivationRequest {
  /** 响应回来时该组的状态（可能已被收起或删除）。 */
  readonly group: ViewGroupState | undefined;
  /** 这次绑定要放进去的实例身份。 */
  readonly expectedViewInstanceId: string;
  /** 该组此刻是否还在可见布局里。 */
  readonly visible: boolean;
}

export function shouldActivateOnBind(request: ActivationRequest): boolean {
  if (!request.visible) return false;
  const group = request.group;
  if (group === undefined) return false;
  if (group.activeViewInstanceId === null) return true;
  return group.activeViewInstanceId === request.expectedViewInstanceId;
}
