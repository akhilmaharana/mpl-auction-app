import { Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/auth';

@Component({
  selector: 'app-admin-login',
  imports: [ReactiveFormsModule],
  templateUrl: './admin-login.html',
  styleUrl: './admin-login.css',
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
