import Link from "next/link";
import { SearchX } from "lucide-react";

import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";

export default function NotFound() {
  return (
    <EmptyState
      icon={SearchX}
      title="페이지를 찾을 수 없습니다"
      description="주소가 바뀌었거나 삭제된 페이지입니다. 왼쪽 메뉴에서 다른 화면을 선택해 주세요."
    >
      <Link href="/" className={buttonVariants({ variant: "outline" })}>
        홈으로 이동
      </Link>
    </EmptyState>
  );
}
