/** 复刻参考稿的 toast（#toast 由 index.html 提供），不引入通知库。 */

let timer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string): void {
  const element = document.getElementById("toast");
  if (!element) return;
  element.textContent = message;
  element.classList.add("show");
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => element.classList.remove("show"), 2200);
}
