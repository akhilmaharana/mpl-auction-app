import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ApiService, AppConfig } from '../../core/api.service';

@Component({
  selector: 'app-home',
  imports: [RouterLink],
  templateUrl: './home.html',
  styleUrl: './home.css',
})
export class Home {
  cfg = signal<AppConfig | null>(null);
  constructor() { inject(ApiService).config().subscribe((c) => this.cfg.set(c)); }
}
