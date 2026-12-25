"use client";

import { useActionState } from "react";
import { saveAccount, type AccountFormState } from "@/app/actions";
import { applyTheme } from "@/components/theme";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import type { Account } from "@/lib/store";

const themes = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

/** Name, email, newsletter and theme, saved by a Server Action (`useActionState`), then a toast. A save that fails
 *  (offline, or a server that runs another version of the app: Next's UnrecognizedActionError) keeps what was typed. */
export function AccountForm({ account }: { account: Account }) {
  const [state, formAction, pending] = useActionState(async (previous: AccountFormState, formData: FormData) => {
    let next: AccountFormState;
    try {
      next = await saveAccount(previous, formData);
    } catch {
      toast.add({ type: "error", title: "Not saved", description: "Check your connection and try again." });
      const typed = (name: string) => formData.get(name)?.toString();
      const before = previous.account ?? account;
      return { ...previous, account: { name: typed("name") ?? before.name, email: typed("email") ?? before.email,
        newsletter: /^(on|true)$/.test(typed("newsletter") ?? ""), theme: (typed("theme") ?? before.theme) as Account["theme"] } };
    }
    if (next.savedAt && next.account) {
      applyTheme(next.account.theme);
      toast.add({ type: "success", title: "Account saved" });
    }
    return next;
  }, { account });
  const values = state.account ?? account;
  const initials = values.name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();

  return (
    <form action={formAction} className="space-y-6 px-4" noValidate>
      <div className="flex items-center gap-3">
        <Avatar className="size-14">
          <AvatarFallback className="text-lg font-semibold">{initials || "?"}</AvatarFallback>
        </Avatar>
        <div className="min-w-0">
          <p className="truncate font-semibold">{values.name || "Your name"}</p>
          <p className="truncate text-sm text-muted-foreground">{values.email}</p>
        </div>
      </div>

      {/* remounted after each save, so the fields start from what was saved (React resets forms after an action) */}
      <div key={state.savedAt ?? 0} className="space-y-5">
        <Field label="Name" htmlFor="name" error={state.errors?.name}>
          <Input id="name" name="name" autoComplete="name" defaultValue={values.name} aria-invalid={!!state.errors?.name} className="h-10" />
        </Field>
        <Field label="Email" htmlFor="email" error={state.errors?.email}>
          <Input id="email" name="email" type="email" inputMode="email" autoComplete="email" defaultValue={values.email} aria-invalid={!!state.errors?.email} className="h-10" />
        </Field>
        <div className="flex items-center justify-between gap-4 rounded-xl border px-4 py-3">
          <Label htmlFor="newsletter" className="flex-col items-start gap-1">
            Newsletter
            <span className="text-xs font-normal text-muted-foreground">New arrivals and offers, once a week.</span>
          </Label>
          <Switch id="newsletter" name="newsletter" defaultChecked={values.newsletter} />
        </div>
        <Field label="Theme" htmlFor="theme">
          <Select name="theme" items={themes} defaultValue={values.theme}>
            <SelectTrigger id="theme" className="h-10 w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {themes.map((theme) => (
                <SelectItem key={theme.value} value={theme.value}>
                  {theme.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>

      <Button type="submit" size="lg" className="h-11 w-full rounded-full" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
