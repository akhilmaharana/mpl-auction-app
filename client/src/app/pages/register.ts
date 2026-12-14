import { Component, inject, signal, computed, input, effect } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router } from '@angular/router';
import { ApiService, AppConfig } from '../core/api.service';
import { AuthService } from '../core/auth';
import { openCheckout } from '../core/razorpay';

@Component({
  selector: 'app-register',
  imports: [ReactiveFormsModule],
  template: `
    <div class="container wrap">
      <h2>Register for the MPL auction</h2>

      @if (cfg(); as c) {
        @if (!c.registrationOpen) {
          <div class="alert info">Registrations are currently closed.</div>
        } @else {
          @if (c.paymentMode === 'free') {
            <div class="alert info">Registration is free right now. No payment is required.</div>
          } @else if (c.mockPayments) {
            <div class="alert info">Test mode: Razorpay keys are not configured, so payments are simulated.</div>
          }

          <div class="tabs" role="tablist">
            <button type="button" role="tab" [attr.aria-selected]="type() === 'player'" (click)="type.set('player')">{{ c.paymentMode === 'free' ? 'Player · Free' : 'Player · ₹' + c.fees.player }}</button>
            <button type="button" role="tab" [attr.aria-selected]="type() === 'team'" (click)="type.set('team')">{{ c.paymentMode === 'free' ? 'Team · Free' : 'Team · ₹' + c.fees.team }}</button>
          </div>

          <form class="card" [formGroup]="form" (ngSubmit)="submit()" novalidate>
            @if (error()) { <div class="alert error" role="alert">{{ error() }}</div> }

            <div class="grid2">
              <div class="field">
                <label for="name">{{ type() === 'player' ? 'Full name' : 'Owner name' }}</label>
                <input id="name" formControlName="name" autocomplete="name" />
                @if (bad('name')) { <div class="err">Enter at least 2 characters</div> }
              </div>
              <div class="field">
                <label for="phone">Mobile number</label>
                <input id="phone" formControlName="phone" inputmode="numeric" autocomplete="tel" placeholder="10-digit number" />
                @if (bad('phone')) { <div class="err">Enter a valid 10-digit Indian mobile number</div> }
              </div>
            </div>
            <div class="field">
              <label for="email">Email</label>
              <input id="email" type="email" formControlName="email" autocomplete="email" />
              @if (bad('email')) { <div class="err">Enter a valid email</div> }
            </div>
            <div class="grid2">
              <div class="field">
                <label for="username">Choose a username</label>
                <input id="username" formControlName="username" autocomplete="username" />
                @if (bad('username')) { <div class="err">Use 3-32 letters, numbers, dots, underscores or hyphens</div> }
              </div>
              <div class="field">
                <label for="password">Create a password</label>
                <input id="password" type="password" formControlName="password" autocomplete="new-password" />
                @if (bad('password')) { <div class="err">Password must be at least 8 characters</div> }
              </div>
            </div>

            @if (type() === 'player') {
              <div class="grid2">
                <div class="field">
                  <label for="role">Playing role</label>
                  <select id="role" formControlName="role">
                    <option value="">Select…</option>
                    @for (r of roles; track r) { <option [value]="r">{{ r }}</option> }
                  </select>
                  @if (bad('role')) { <div class="err">Select a role</div> }
                </div>
                <div class="field">
                  <label for="bat">Batting style</label>
                  <select id="bat" formControlName="battingStyle">
                    <option value="">Select…</option>
                    <option>Right-hand</option>
                    <option>Left-hand</option>
                  </select>
                  @if (bad('battingStyle')) { <div class="err">Select a batting style</div> }
                </div>
                <div class="field">
                  <label for="bowl">Bowling style <span class="opt">(optional)</span></label>
                  <input id="bowl" formControlName="bowlingStyle" placeholder="e.g. Right-arm medium" />
                </div>
                <div class="field">
                  <label for="age">Age</label>
                  <input id="age" type="number" formControlName="age" min="10" max="99" />
                  @if (bad('age')) { <div class="err">Enter a valid age</div> }
                </div>
                <div class="field">
                  <label for="prev">Previous team <span class="opt">(optional)</span></label>
                  <input id="prev" formControlName="previousTeam" />
                </div>
                <div class="field">
                  <label for="jersey">Jersey size <span class="opt">(optional)</span></label>
                  <select id="jersey" formControlName="jerseySize">
                    <option value="">Select…</option>
                    @for (s of sizes; track s) { <option>{{ s }}</option> }
                  </select>
                </div>
              </div>
            } @else {
              <div class="grid2">
                <div class="field">
                  <label for="tn">Team name</label>
                  <input id="tn" formControlName="teamName" />
                  @if (bad('teamName')) { <div class="err">Team name is required</div> }
                </div>
                <div class="field">
                  <label for="cap">Captain name <span class="opt">(optional)</span></label>
                  <input id="cap" formControlName="captainName" />
                </div>
                <div class="field">
                  <label for="city">City <span class="opt">(optional)</span></label>
                  <input id="city" formControlName="city" />
                </div>
              </div>
            }

            <button class="btn" type="submit" [disabled]="busy()">
              {{ busy() ? 'Please wait…' : c.paymentMode === 'free' ? 'Complete free registration' : 'Pay ₹' + fee() + ' and register' }}
            </button>
          </form>
        }
      } @else {
        <p>Loading…</p>
      }
    </div>
  `,
  styles: `
    .wrap { max-width: 720px; padding-top: 32px; padding-bottom: 32px; }
    .tabs { display: flex; gap: 8px; margin-bottom: 16px; }
    .tabs button { flex: 1; padding: 10px; font: inherit; font-weight: 600; border: 1px solid var(--line); background: var(--card); color: var(--ink); border-radius: 10px; cursor: pointer; }
    .tabs button[aria-selected='true'] { background: var(--green-700); color: #fff; border-color: var(--green-700); }
    .opt { color: var(--muted); font-weight: 400; }
  `,
})
export class Register {
  private api = inject(ApiService);
  private auth = inject(AuthService);
  private router = inject(Router);
  private fb = inject(FormBuilder).nonNullable;

  /** Bound from ?type=player|team via withComponentInputBinding */
  initialType = input<string | undefined>(undefined, { alias: 'type' });
  type = signal<'player' | 'team'>('player');
  cfg = signal<AppConfig | null>(null);
  busy = signal(false);
  error = signal('');
  roles = ['Batter', 'Bowler', 'All-rounder', 'Wicket-keeper'];
  sizes = ['S', 'M', 'L', 'XL', 'XXL'];

  fee = computed(() => {
    const c = this.cfg();
    return c ? c.fees[this.type()] : 0;
  });

  form = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(2)]],
    phone: ['', [Validators.required, Validators.pattern(/^(\+91)?[6-9]\d{9}$/)]],
    email: ['', [Validators.required, Validators.email]],
    username: ['', [Validators.required, Validators.minLength(3), Validators.maxLength(32), Validators.pattern(/^[A-Za-z0-9._-]+$/)]],
    password: ['', [Validators.required, Validators.minLength(8), Validators.maxLength(128)]],
    role: [''], battingStyle: [''], bowlingStyle: [''], age: [null as number | null],
    previousTeam: [''], jerseySize: [''],
    teamName: [''], captainName: [''], city: [''],
  });

  constructor() {
    this.api.config().subscribe((c) => this.cfg.set(c));
    effect(() => { if (this.initialType() === 'team') this.type.set('team'); });
    // Type-specific required fields switch with the tab.
    effect(() => {
      const f = this.form.controls;
      const player = this.type() === 'player';
      const set = (ctrl: typeof f.role, on: boolean, extra: any[] = []) => {
        ctrl.setValidators(on ? [Validators.required, ...extra] : []);
        ctrl.updateValueAndValidity({ emitEvent: false });
      };
      set(f.role, player); set(f.battingStyle, player);
      set(f.age as any, player, [Validators.min(10), Validators.max(99)]);
      set(f.teamName, !player, [Validators.minLength(2)]);
    });
  }

  bad(name: keyof typeof this.form.controls) {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || c.dirty);
  }

  async submit() {
    this.error.set('');
    this.form.markAllAsTouched();
    if (this.form.invalid) return;
    const cfg = this.cfg();
    if (!cfg) {
      this.fail('Registration settings are still loading. Please try again.');
      return;
    }
    this.busy.set(true);
    const body = { type: this.type(), ...this.form.getRawValue() };

    this.api.register(body).subscribe({
      next: async (created) => {
        this.auth.establishSession({ token: created.token, username: created.username, role: created.role });
        if (created.paymentMode === 'free') {
          this.router.navigate(['/success', created.registrationId]);
          return;
        }
        try {
          let proof;
          if (created.paymentMode === 'mock') {
            proof = await new Promise<any>((res, rej) => this.api.mockPay(created.order.id).subscribe({ next: res, error: rej }));
          } else {
            if (!cfg.razorpayKeyId) {
              this.fail('Payment is not configured. Please contact the organisers.');
              return;
            }
            proof = await openCheckout({
              keyId: cfg.razorpayKeyId,
              orderId: created.order.id,
              amountPaise: created.order.amount,
              prefill: created.prefill,
              description: `MPL ${this.type()} registration`,
            });
          }
          this.api.verify(proof).subscribe({
            next: (v) => this.router.navigate(['/success', v.registrationId]),
            error: (e) => this.fail(e.error?.error || 'We could not confirm your payment. If money was deducted, contact the organisers with your payment ID: ' + proof.razorpay_payment_id),
          });
        } catch (e: any) {
          this.fail(e?.message === 'dismissed' ? 'Payment was cancelled. You can try again.' : e?.message || 'Payment failed');
        }
      },
      error: (e) => this.fail(e.status === 429 ? 'Too many attempts. Please wait a few minutes.' : e.error?.error || 'Something went wrong'),
    });
  }

  private fail(msg: string) { this.error.set(msg); this.busy.set(false); }
}
