import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiQuery } from '@nestjs/swagger';
import { SensitiveThrottle } from '../common/decorators/sensitive-throttle.decorator';
import { GoogleMapsService } from './google-maps.service';
import {
  GeocodeDto,
  ReverseGeocodeDto,
  GeocodeResponse,
  PlacesAutocompleteDto,
  PlaceDetailsDto,
  PlacesSearchDto,
  LandmarkPlacesQueryDto,
  PlacePrediction,
  PlaceDetails,
  LandmarkPlace,
  DirectionsDto,
  DirectionsResponse,
} from './dto/google-maps.dto';

@ApiTags('Google Maps')
@Controller('google-maps')
export class GoogleMapsController {
  constructor(private readonly googleMapsService: GoogleMapsService) {}

  @Post('geocode')
  @SensitiveThrottle(30, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Geocode an address to coordinates' })
  @ApiResponse({ status: 200, description: 'Address geocoded successfully', type: GeocodeResponse })
  async geocode(@Body() dto: GeocodeDto): Promise<GeocodeResponse> {
    return this.googleMapsService.geocode(dto);
  }

  @Post('reverse-geocode')
  @SensitiveThrottle(30, 60000)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reverse geocode coordinates to address' })
  @ApiResponse({ status: 200, description: 'Coordinates reverse geocoded successfully', type: GeocodeResponse })
  async reverseGeocode(@Body() dto: ReverseGeocodeDto): Promise<GeocodeResponse> {
    return this.googleMapsService.reverseGeocode(dto);
  }

  @Get('places/autocomplete')
  @SensitiveThrottle(60, 60000)
  @ApiOperation({ summary: 'Get place autocomplete predictions' })
  @ApiResponse({ status: 200, description: 'Autocomplete predictions retrieved successfully', type: [PlacePrediction] })
  async placesAutocomplete(@Query() dto: PlacesAutocompleteDto): Promise<PlacePrediction[]> {
    return this.googleMapsService.placesAutocomplete(dto);
  }

  @Get('places/details')
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get place details by place ID' })
  @ApiResponse({ status: 200, description: 'Place details retrieved successfully', type: PlaceDetails })
  async getPlaceDetails(@Query() dto: PlaceDetailsDto): Promise<PlaceDetails> {
    return this.googleMapsService.getPlaceDetails(dto);
  }

  @Get('places/search')
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Search for places using text query' })
  @ApiResponse({ status: 200, description: 'Places found successfully', type: [PlaceDetails] })
  async placesSearch(@Query() dto: PlacesSearchDto): Promise<PlaceDetails[]> {
    return this.googleMapsService.placesSearch(dto);
  }

  @Get('places/landmarks')
  @SensitiveThrottle(30, 60000)
  @ApiOperation({ summary: 'Get curated landmarks for a city, with Kinshasa enabled by default' })
  @ApiResponse({ status: 200, description: 'Landmarks retrieved successfully', type: [LandmarkPlace] })
  async getLandmarks(@Query() dto: LandmarkPlacesQueryDto): Promise<LandmarkPlace[]> {
    return this.googleMapsService.getLandmarks(dto);
  }

  @Post('directions')
  @HttpCode(HttpStatus.OK)
  @SensitiveThrottle(20, 60000) // 20 requests per minute per IP
  @ApiOperation({ summary: 'Get directions between origin and destination' })
  @ApiResponse({ status: 200, description: 'Directions retrieved successfully', type: DirectionsResponse })
  async getDirections(@Body() dto: DirectionsDto): Promise<DirectionsResponse> {
    return this.googleMapsService.getDirections(dto);
  }
}

