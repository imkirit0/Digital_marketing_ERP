import { redirect } from "next/navigation";
import { login } from "@/app/actions";
import { Form, Submit } from "@/components/form";
import { Logo } from "@/components/nav";
import { currentUser } from "@/lib/auth";

export default async function LoginPage() {
  if (await currentUser()) redirect("/");
  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <div className="section w-full max-w-sm">
        <div className="mb-6"><Logo /><h1 className="mt-4">Marketing Operations</h1><p className="muted">Sign in to see your work for today.</p></div>
        <Form action={login}>
          <label className="field">Username<input className="input" name="username" autoComplete="username" autoCapitalize="none" autoFocus /></label>
          <label className="field">Password<input className="input" name="password" type="password" autoComplete="current-password" /></label>
          <Submit>Sign in</Submit>
        </Form>
        <p className="muted mt-4">Forgot your password? Ask Basil to set a temporary one.</p>
      </div>
    </main>
  );
}
