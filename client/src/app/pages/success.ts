import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-success',
  imports: [RouterLink],
  template: `
    <div class="container wrap">
      <div class="card">
        <div class="tick" aria-hidden="true">✓</div>
        <h2>Payment received</h2>
        <p>Your registration <strong>#{{ id() }}</strong> is confirmed. Keep this number for reference. The organisers will contact you on the mobile number you provided.</p>
        <a class="btn dark" routerLink="/">Back to home</a>
      </div>
    </div>
  `,
  styles: `
    .wrap { max-width: 520px; padding-top: 56px; text-align: center; }
    .tick { width: 64px; height: 64px; border-radius: 50%; background: var(--ok); color: #fff; font-size: 2rem; display: grid; place-items: center; margin: 0 auto 12px; }
  `,
})
export class Success {
  id = input.required<string>(); // bound from the route param via withComponentInputBinding
}
