import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService, AppConfig } from '../core/api.service';

@Component({
  selector: 'app-home',
  imports: [RouterLink],
  template: `
    <section class="hero">
      <div class="container">
        <p class="eyebrow">Season auction</p>
        <h1>MPL Player Auction</h1>
        <p class="lead">Register as a player to enter the auction pool, or register your franchise to bid for your squad.</p>
        @if (cfg(); as c) {
          @if (c.registrationOpen) {
            <a class="btn" routerLink="/register" [queryParams]="{ type: 'player' }">Register as player &middot; ₹{{ c.fees.player }}</a>
            <a class="btn secondary" routerLink="/register" [queryParams]="{ type: 'team' }">Register a team &middot; ₹{{ c.fees.team }}</a>
          } @else {
            <div class="alert info">Registrations are currently closed.</div>
          }
        }
      </div>
    </section>
    <section class="container steps">
      <div class="card"><span class="n">1</span><h3>Fill the form</h3><p>Tell us about your playing role or your franchise.</p></div>
      <div class="card"><span class="n">2</span><h3>Pay securely</h3><p>UPI, cards or netbanking through Razorpay.</p></div>
      <div class="card"><span class="n">3</span><h3>You're in</h3><p>Paid registrations are added to the auction list by the organisers.</p></div>
    </section>
  `,
  styles: `
    .hero { background: linear-gradient(135deg, var(--green-900), var(--green-700)); color: #fff; padding: 72px 0 64px; }
    .eyebrow { color: var(--gold); text-transform: uppercase; letter-spacing: .15em; font-size: .8rem; font-weight: 600; margin: 0 0 8px; }
    .lead { max-width: 560px; font-size: 1.1rem; color: #dcefe4; margin: 12px 0 28px; }
    .hero .btn { margin: 0 12px 12px 0; }
    .hero .btn.secondary { color: #fff; border-color: rgba(255,255,255,.4); }
    .steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin: -28px auto 0; position: relative; }
    .n { display: inline-grid; place-items: center; width: 32px; height: 32px; border-radius: 50%; background: var(--gold); color: #1d1600; font-weight: 700; margin-bottom: 8px; }
    .steps p { margin: 0; color: var(--muted); }
  `,
})
export class Home {
  cfg = signal<AppConfig | null>(null);
  constructor() { inject(ApiService).config().subscribe((c) => this.cfg.set(c)); }
}
