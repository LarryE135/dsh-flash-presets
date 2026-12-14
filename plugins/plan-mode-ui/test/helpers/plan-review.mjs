// 原生工具和 PTC 子调用都会先发 tools/result，再在接受下一步时提交 plan/mode。
export function approvedReview(h) {
  h.fire("tools/result", { agent: { session: h.session }, name: "exit_plan_mode", callId: "review" },
    { isError: false, value: { approved: true } });
}
