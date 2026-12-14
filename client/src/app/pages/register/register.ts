import { Component, inject, signal, computed, input, effect } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, AppConfig } from '../../core/api.service';
import { AuthService } from '../../core/auth';
import { openCheckout } from '../../core/razorpay';

@Component({
  selector: 'app-register',
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './register.html',
  styleUrl: './register.css',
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
        if (created.paymentMode === 'bypass') {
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
