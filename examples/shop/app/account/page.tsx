import type { Metadata } from "next";
import { Suspense } from "react";
import { LargeTitle } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getAccount } from "@/lib/store";
import { AccountForm } from "./account-form";

export const metadata: Metadata = { title: "Account" };

export default function AccountPage() {
  return (
    <main className="mx-auto max-w-2xl pb-28">
      <LargeTitle title="Account" />
      <Suspense fallback={<FormSkeleton />}>
        <Account />
      </Suspense>
    </main>
  );
}

/** Read per request: the account changes at runtime. */
async function Account() {
  return <AccountForm account={await getAccount()} />;
}

function FormSkeleton() {
  return (
    <div aria-busy className="space-y-6 px-4">
      <div className="flex items-center gap-3">
        <Skeleton className="size-14 rounded-full" />
        <div className="space-y-2">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-44" />
        </div>
      </div>
      {[1, 2, 3, 4].map((i) => (
        <Skeleton key={i} className="h-10 w-full" />
      ))}
    </div>
  );
}
