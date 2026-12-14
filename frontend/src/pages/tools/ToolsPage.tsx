import { useEffect, useState } from "react";
import { useInterfaceLanguage } from "@/bridge/appearance";
import { canHandleSpaUrl, navigate, withModernQuery } from "@/bridge/router";
import { Card, CardTitle } from "@/components/ui/card";

export function ToolsPage() {
  const { locale } = useInterfaceLanguage();
  const en = locale === "en";
  const [tab] = useState(() => new URLSearchParams(window.location.search).get("tab"));
  const destination = tab === "convert" ? "/settings?section=storage#mineru"
    : tab === "calendar" ? "/settings?section=storage#calendar" : "/lab?skill=discover";
  const title = tab === "convert" ? (en ? "Storage & conversion" : "存储与转换设置")
    : tab === "calendar" ? (en ? "Schedule & Reminders" : "日程与提醒")
    : (en ? "Discover papers" : "发现论文");

  useEffect(() => {
    const { pathname } = window.location;
    if (pathname !== "/tools" && pathname !== "/app/tools") return;
    const url = new URL(withModernQuery(destination), window.location.origin);
    if (canHandleSpaUrl(url)) navigate(destination, { replace: true });
    else window.location.replace(url.href);
  }, [destination]);

  return <Card className="mx-auto my-8 max-w-md">
    <CardTitle>{en ? "Research tools" : "科研工具"}</CardTitle>
    <a className="mt-2 inline-block text-accent hover:underline" href={withModernQuery(destination)}>{title}</a>
  </Card>;
}
