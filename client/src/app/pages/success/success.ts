import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-success',
  imports: [RouterLink],
  templateUrl: './success.html',
  styleUrl: './success.css',
})
export class Success {
  id = input.required<string>(); // bound from the route param via withComponentInputBinding
}
