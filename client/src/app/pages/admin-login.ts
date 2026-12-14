import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../core/auth';

@Component({
  selector: 'app-admin-login',
  imports: [ReactiveFormsModule],
  template: `
    <div class="container wrap">
      <form class="card" [formGroup]="form" (ngSubmit)="submit()">
        <h2>Admin login</h2>
        @if (error()) { <div class="alert error" role="alert">{{ error() }}</div> }
        <div class="field">
          <label for="u">Username</label>
          <input id="u" formControlName="username" autocomplete="username" />
        </div>
        <div class="field">
          <label for="p">Password</label>
          <input id="p" type="password" formControlName="password" autocomplete="current-password" />
        </div>
        <button class="btn dark" type="submit" [disabled]="form.invalid || busy()">
          {{ busy() ? 'Signing in…' : 'Sign in' }}
        </button>
      </form>
    </div>
  `,
  styles: `.wrap { max-width: 420px; padding-top: 56px; }`,
})
export class AdminLogin {
  private auth = inject(AuthService);
  private router = inject(Router);
  form = inject(FormBuilder).nonNullable.group({
    username: ['', Validators.required],
    password: ['', Validators.required],
  });
  busy = signal(false);
  error = signal('');

  submit() {
    if (this.form.invalid) return;
    this.busy.set(true);
    this.error.set('');
    const { username, password } = this.form.getRawValue();
    this.auth.loginAdmin(username, password).subscribe({
      next: () => this.router.navigate(['/admin']),
      error: (e) => {
        this.busy.set(false);
        this.error.set(e.status === 429 ? 'Too many attempts. Try again in a few minutes.' : e.error?.error || 'Login failed');
      },
    });
  }
}
